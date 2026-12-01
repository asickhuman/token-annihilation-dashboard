"""Discover local model servers and import Prometheus token-counter deltas."""
import collections
import hashlib
import json
import math
import re
import subprocess
from datetime import datetime
from pathlib import Path
from urllib.request import Request, urlopen
from zoneinfo import ZoneInfo

ET = ZoneInfo('America/New_York')
FLASH = 'qwen3.8-flash-next-iq3_s'

COUNTING_PROXIES = {
    11435: {'upstream': 11434, 'name': 'ollama-proxy'},
    8889: {'upstream': 8888, 'name': 'tensorfold-proxy'},
    11436: {'upstream': 8080, 'name': 'strata-proxy'},
    8891: {'upstream': 8890, 'name': 'tensorfold-eval-proxy'},  # Nov 24: Inkling 2 Mini TF / TF 1.3.3 evals
}
DASH_PORTS = {11480, 11486, 11489, 11490, 11491}
SKIP_PORTS = {
    22, 53, 80, 443, 631, 4096, 11000, 8443, 8444, 5353, 53781, 33425,
} | DASH_PORTS | set(COUNTING_PROXIES)
DEFAULT_SERVERS = {
    8888: {'kind': 'tensorfold', 'name': 'fp4', 'metrics_path': '/metrics'},
    8890: {'kind': 'tensorfold', 'name': 'tensorfold-eval', 'metrics_path': '/metrics'},
    8000: {'kind': 'vllm', 'name': 'vllm', 'metrics_path': '/metrics'},
    8080: {'kind': 'openai', 'name': 'strata', 'metrics_path': '/metrics'},
    11434: {'kind': 'ollama', 'name': 'ollama', 'metrics_path': '/metrics'},
}
PROM_LINE = re.compile(
    r'^(?P<name>[a-zA-Z_:][a-zA-Z0-9_:]*)(?:\{(?P<labels>[^}]*)\})?\s+'
    r'(?P<value>[-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?)'
)
REGISTER_HOW = (
    'To register a server discovery might miss, add it to '
    '~/.token-annihilator/local-servers.json as '
    '{"servers": {"8890": {"kind": "tensorfold", "model": "Qwen3.8-Flash-Next", '
    '"metrics_path": "/metrics", "enabled": true}}}. '
    'Loopback OpenAI-compatible, TensorFold, or vLLM servers that expose /metrics '
    'are picked up automatically when they listen on this machine. '
    'Counting proxies (11435->11434, 8889->8888, 11436->8080, 8891->8890) are never scraped; '
    'their traffic is already source=proxy. Metrics deltas subtract tokens already '
    'recorded for the same model in the scrape window (proxy, logs, and receipts).'
)


def is_tensorfold_container(name, image=''):
    """Match live FP4 (qwen38-flash-next-tf), tf-* batches, and TensorFold images."""
    n, i = (name or '').lower(), (image or '').lower()
    return (
        'tensorfold' in n or 'tensorfold' in i
        or n.startswith('tf-') or n.endswith('-tf') or '-tf-' in n
    )


def http_get(url, timeout=2.0):
    try:
        req = Request(url, headers={'User-Agent': 'token-annihilator-usage-sync'})
        with urlopen(req, timeout=timeout) as resp:
            return resp.status, resp.read()
    except Exception:
        return None, b''


def parse_prom(text):
    rows = []
    for line in text.splitlines():
        if not line or line.startswith('#'):
            continue
        m = PROM_LINE.match(line)
        if not m:
            continue
        labels = {}
        raw = m.group('labels') or ''
        if raw:
            for part in raw.split(','):
                if '=' in part:
                    key, val = part.split('=', 1)
                    labels[key.strip()] = val.strip().strip('"')
        try:
            value = float(m.group('value'))
        except ValueError:
            continue
        if not math.isfinite(value):
            continue
        rows.append((m.group('name'), labels, value))
    return rows


def _model_label(labels):
    for key in ('model_name', 'model', 'exported_model'):
        if labels.get(key):
            return labels[key]
    return ''


def _usable_token_metric(name, kind):
    low = name.lower()
    if any(s in low for s in ('cached', '_running', 'running_', '_bucket', 'created', '_ratio', 'ratio_', '_bytes')):
        return False
    if kind == 'prompt' and 'prompt_tokens' not in low:
        return False
    if kind == 'generation' and 'generation_tokens' not in low and 'completion_tokens' not in low:
        return False
    return low.endswith('_total') or low.endswith('_sum')


REQUEST_FAMILY_PRIORITY = ('e2e_request_latency_seconds_count', 'request_success_total',
                           'request_latency_seconds_count', 'requests_total')
LATENCY_FAMILY_PRIORITY = ('e2e_request_latency_seconds_sum', 'request_latency_seconds_sum')


def _pick_family(fams, priority):
    """Deterministic: first suffix in priority order, then alphabetical name."""
    for suffix in priority:
        hits = sorted(n for n in fams if n.lower().endswith(suffix) and
                      (suffix != 'request_latency_seconds_count' or not n.lower().endswith('e2e_request_latency_seconds_count')) and
                      (suffix != 'request_latency_seconds_sum' or not n.lower().endswith('e2e_request_latency_seconds_sum')))
        if hits:
            return hits[0]
    return sorted(fams)[0]


def _latency_for(req_name, lat):
    """Latency sum from the same histogram as the chosen request counter, else best available."""
    if not lat:
        return None
    if req_name.endswith('_count'):
        twin = req_name[:-len('_count')] + '_sum'
        if twin in lat:
            return twin
    return _pick_family(lat, LATENCY_FAMILY_PRIORITY)


def token_counters(parsed):
    """Group Prometheus token counters by model label (empty string if unlabeled)."""
    groups = collections.defaultdict(lambda: dict(prompt=None, generation=None, requests=None, latency_sum=None))
    # Request/latency counters per metric family name. Servers often export the same
    # histogram twice (TensorFold: request_latency_seconds_* and e2e_request_latency_seconds_*),
    # so pick ONE family per model instead of summing them (Neon C2b, 2026-11-29).
    req_fams = collections.defaultdict(dict)
    lat_fams = collections.defaultdict(dict)

    def add(kind, name, labels, value):
        if not _usable_token_metric(name, kind):
            return
        model = _model_label(labels)
        cur = groups[model][kind]
        prefer_total = name.lower().endswith('_total')
        if cur is None:
            groups[model][kind] = (name, value)
        elif cur[0] == name:
            groups[model][kind] = (name, cur[1] + value)
        elif prefer_total and not cur[0].lower().endswith('_total'):
            groups[model][kind] = (name, value)

    for name, labels, value in parsed:
        low = name.lower()
        if 'prompt_tokens' in low:
            add('prompt', name, labels, value)
        if 'generation_tokens' in low or 'completion_tokens' in low:
            add('generation', name, labels, value)
        if low.endswith('request_latency_seconds_count') or low.endswith('requests_total') or low.endswith('request_success_total'):
            if 'bucket' in low or 'running' in low or 'waiting' in low:
                continue
            model = _model_label(labels)
            fam = req_fams[model]
            fam[name] = fam.get(name, 0) + value  # same family across labels sums; families never mix
        if low.endswith('request_latency_seconds_sum'):
            model = _model_label(labels)
            fam = lat_fams[model]
            fam[name] = fam.get(name, 0) + value
    for model, fam in req_fams.items():
        name = _pick_family(fam, REQUEST_FAMILY_PRIORITY)
        groups[model]['requests'] = fam[name]
        lat = lat_fams.get(model) or {}
        lat_name = _latency_for(name, lat)
        groups[model]['latency_sum'] = lat[lat_name] if lat_name else None
    for model, lat in lat_fams.items():
        if model not in req_fams:
            groups[model]['latency_sum'] = lat[_pick_family(lat, LATENCY_FAMILY_PRIORITY)]
    out = {}
    for model, data in groups.items():
        prompt = data['prompt'][1] if data['prompt'] else None
        gen = data['generation'][1] if data['generation'] else None
        if prompt is None and gen is None:
            continue
        out[model] = dict(
            prompt=int(round(prompt or 0)),
            generation=int(round(gen or 0)),
            requests=None if data['requests'] is None else int(round(data['requests'])),
            latency_sum=data['latency_sum'],
        )
    return out


def models_from_openai(body):
    try:
        data = json.loads(body.decode() if isinstance(body, bytes) else body)
    except (ValueError, UnicodeDecodeError):
        return []
    return [m.get('id') for m in data.get('data', []) if isinstance(m, dict) and m.get('id')]


def metrics_delta(prev, current, instance_id):
    """Return (prompt_delta, gen_delta, req_delta, latency_delta, reset)."""
    cur_p, cur_g = current['prompt'], current['generation']
    cur_r, cur_l = current.get('requests'), current.get('latency_sum')
    if prev is None or prev.get('instance_id') != instance_id:
        return cur_p, cur_g, cur_r, cur_l, True
    old_p, old_g = prev.get('prompt'), prev.get('generation')
    if old_p is None or old_g is None:
        return cur_p, cur_g, cur_r, cur_l, True
    if cur_p < old_p or cur_g < old_g:
        return cur_p, cur_g, cur_r, cur_l, True
    req_delta = None
    if cur_r is not None and prev.get('requests') is not None and cur_r >= prev['requests']:
        req_delta = cur_r - prev['requests']
    lat_delta = None
    if cur_l is not None and prev.get('latency_sum') is not None and cur_l >= prev['latency_sum']:
        lat_delta = cur_l - prev['latency_sum']
    return cur_p - old_p, cur_g - old_g, req_delta, lat_delta, False


def remain_after_already(tin, tout, already):
    """Subtract already-counted tokens. already is {input, output} or a combined int."""
    tin, tout = tin or 0, tout or 0
    if isinstance(already, dict):
        remain_in = max(0, tin - int(already.get('input') or 0))
        remain_out = max(0, tout - int(already.get('output') or 0))
        return remain_in, remain_out
    combined = tin + tout
    remain = max(0, combined - int(already or 0))
    if combined <= 0 or remain <= 0:
        return 0, 0
    remain_in = int(round(tin * remain / combined))
    return remain_in, remain - remain_in


def model_aliases(model):
    names = {model}
    low = (model or '').lower()
    if low in ('qwen3.8-flash-next', FLASH, 'qwen3.8-flash-next-fp4', 'qwen3.8 flash fp4 (tensorfold)'):
        names.update({'Qwen3.8-Flash-Next', FLASH, 'qwen3.8-flash-next-fp4'})
    return names


def listen_ports():
    ports = set()
    try:
        out = subprocess.run(['ss', '-lnt'], capture_output=True, text=True, timeout=5).stdout
    except Exception:
        out = ''
    for line in out.splitlines():
        parts = line.split()
        if len(parts) < 4 or parts[0] == 'State':
            continue
        addr = parts[3]
        if not addr.rsplit(':', 1)[-1].isdigit():
            continue
        port = int(addr.rsplit(':', 1)[-1])
        host = addr[:addr.rfind(':')].strip('[]')
        if host in ('0.0.0.0', '127.0.0.1', '*', '::', '::1', ''):
            ports.add(port)
    return ports


def _started_ts(value):
    if not value:
        return None
    try:
        dt = datetime.fromisoformat(value.replace('Z', '+00:00'))
        return dt.timestamp() if dt.tzinfo else None
    except ValueError:
        return None


def docker_published():
    """port -> {name, image, container_id, started_ts}."""
    mapping = {}
    try:
        out = subprocess.run(
            ['docker', 'ps', '--format', '{{.ID}}\t{{.Names}}\t{{.Image}}\t{{.Ports}}'],
            capture_output=True, text=True, timeout=20,
        ).stdout
    except Exception:
        return mapping
    port_re = re.compile(r'(?:0\.0\.0\.0|127\.0\.0\.1|\[::\]):(\d+)->')
    for line in out.splitlines():
        parts = line.split('\t')
        if len(parts) < 4:
            continue
        cid, name, image, ports = parts[0], parts[1], parts[2], parts[3]
        started = None
        try:
            ins = subprocess.run(
                ['docker', 'inspect', '-f', '{{.State.StartedAt}}', cid],
                capture_output=True, text=True, timeout=10,
            ).stdout.strip()
            started = _started_ts(ins)
        except Exception:
            started = None
        # Host-network containers may have empty Ports; map known names later.
        found = list(port_re.finditer(ports or ''))
        if not found and name:
            # still record under a fake key if we can infer later via classify
            pass
        for m in found:
            mapping[int(m.group(1))] = dict(name=name, image=image, container_id=cid, started_ts=started)
    return mapping


def docker_containers():
    """All running containers, including host-network ones without published ports."""
    rows = []
    try:
        out = subprocess.run(
            ['docker', 'ps', '--format', '{{.ID}}\t{{.Names}}\t{{.Image}}\t{{.Ports}}'],
            capture_output=True, text=True, timeout=20,
        ).stdout
    except Exception:
        return rows
    for line in out.splitlines():
        parts = line.split('\t')
        if len(parts) < 3:
            continue
        cid, name, image = parts[0], parts[1], parts[2]
        ports = parts[3] if len(parts) > 3 else ''
        started = None
        try:
            ins = subprocess.run(
                ['docker', 'inspect', '-f', '{{.State.StartedAt}}\t{{range $p,$v := .NetworkSettings.Ports}}{{$p}}={{(index $v 0).HostPort}} {{end}}', cid],
                capture_output=True, text=True, timeout=10,
            ).stdout.strip()
            started_raw, _, hostmap = ins.partition('\t')
            started = _started_ts(started_raw)
        except Exception:
            hostmap = ''
        rows.append(dict(name=name, image=image, container_id=cid, started_ts=started, ports=ports, hostmap=hostmap if 'hostmap' in dir() else ''))
    return rows


def load_registry(home):
    path = Path(home) / '.token-annihilator/local-servers.json'
    data = None
    if path.exists():
        try:
            data = json.loads(path.read_text())
        except (OSError, ValueError):
            data = None
    servers = {}
    if isinstance(data, dict):
        for key, cfg in (data.get('servers') or {}).items():
            try:
                port = int(key)
            except (TypeError, ValueError):
                continue
            if not isinstance(cfg, dict) or cfg.get('enabled') is False:
                continue
            servers[port] = dict(cfg)
            servers[port].setdefault('source', 'registry')
    return servers


def classify_server(port, hint, docker_info):
    cfg = dict(DEFAULT_SERVERS.get(port) or {})
    cfg.update(hint or {})
    kind = cfg.get('kind')
    image = (docker_info or {}).get('image') or ''
    name = (docker_info or {}).get('name') or cfg.get('name') or ('port-%s' % port)
    if not kind:
        if is_tensorfold_container(name, image):
            kind = 'tensorfold'
        elif 'vllm' in image.lower() or 'vllm' in name.lower() or 'inkling' in name.lower():
            kind = 'vllm'
        elif port == 11434:
            kind = 'ollama'
        else:
            kind = 'openai'
    cfg['kind'] = kind
    cfg['name'] = name
    cfg.setdefault('metrics_path', '/metrics')
    if docker_info:
        cfg['container'] = docker_info.get('name')
        cfg['image'] = docker_info.get('image')
        cfg['instance_id'] = docker_info.get('container_id')
        cfg['started_ts'] = docker_info.get('started_ts')
    return cfg


def discover_servers(home, skipped):
    registry = load_registry(home)
    listening = listen_ports()
    dock = docker_published()
    # Host-network TensorFold (FP4 binds 0.0.0.0:8888 with empty docker Ports).
    for row in docker_containers():
        if is_tensorfold_container(row['name'], row['image']):
            # Prefer 8888/8890 if those ports are listening and unassigned.
            for guess in (8888, 8890):
                if guess in listening and guess not in dock:
                    dock[guess] = row
                    break
            else:
                # If image/name is TensorFold and only one leftover http port, leave discovery
                # of unknown ports to listen_ports + classify.
                pass
    # Do not probe every loopback port. New servers are picked up if they use a
    # known serving port, are published by Docker, or are listed in the registry.
    ports = set(DEFAULT_SERVERS) | set(registry) | set(dock)
    found = {}
    for port in sorted(ports):
        if port in SKIP_PORTS:
            continue
        if port not in listening and port not in dock:
            skipped['metrics_port_not_listening'] += 1
            continue
        found[port] = classify_server(port, registry.get(port), dock.get(port))
    return found


def probe_server(port, cfg, skipped):
    path = cfg.get('metrics_path') or '/metrics'
    status, body = http_get('http://127.0.0.1:%s%s' % (port, path), timeout=2.0)
    counters = {}
    if status == 200 and body:
        text = body.decode('utf-8', 'replace')
        if '#' in text or 'tokens' in text:
            counters = token_counters(parse_prom(text))
    models = list(cfg.get('model') and [cfg['model']] or [])
    st, mbody = http_get('http://127.0.0.1:%s/v1/models' % port, timeout=2.0)
    if st == 200 and mbody:
        models = models_from_openai(mbody) or models
    if not counters:
        if cfg.get('kind') == 'ollama':
            skipped['metrics_ollama_no_token_counters'] += 1
        else:
            skipped['metrics_no_token_counters'] += 1
        return None
    if list(counters.keys()) == [''] and len(models) == 1:
        counters[models[0]] = counters.pop('')
    return dict(counters=counters, models=models, cfg=cfg)


def write_json(path, data):
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(path.suffix + '.tmp')
    tmp.write_text(json.dumps(data, indent=2, sort_keys=True, default=str) + '\n')
    tmp.replace(path)


def metrics_rows(home, skipped, dry_run=False, now=None, already_fn=None, cursor=None,
                 cursor_writer=None, discover=None, probe=None, snapshot_writer=None):
    """Yield metrics-direct rows for counter deltas, after subtracting already-counted tokens."""
    live_now = now is None
    now = datetime.now(ET).timestamp() if now is None else now
    home = Path(home)
    cursor_path = home / '.token-annihilator/metrics-cursor.json'
    discovered_path = home / '.token-annihilator/local-servers-discovered.json'
    if cursor is None:
        try:
            cursor = json.loads(cursor_path.read_text()) if cursor_path.exists() else {}
        except (OSError, ValueError):
            cursor = {}
    if not isinstance(cursor, dict):
        cursor = {}
    servers = (discover or (lambda: discover_servers(home, skipped)))()
    snapshot = dict(
        time=datetime.fromtimestamp(now, ET).isoformat(),
        counting_proxies={str(k): v for k, v in COUNTING_PROXIES.items()},
        skip_ports=sorted(SKIP_PORTS),
        servers={str(p): {k: v for k, v in cfg.items()} for p, cfg in servers.items()},
        register_how=REGISTER_HOW,
    )
    if not dry_run:
        (snapshot_writer or write_json)(discovered_path, snapshot)

    probe = probe or (lambda port, cfg: probe_server(port, cfg, skipped))
    for port, cfg in servers.items():
        probed = probe(port, cfg)
        if not probed:
            continue
        if live_now:
            now = datetime.now(ET).timestamp()
        instance = cfg.get('instance_id') or ('port-%s' % port)
        started = cfg.get('started_ts')
        for model, counts in probed['counters'].items():
            model_name = model or (probed['models'][0] if probed['models'] else cfg.get('name') or ('port-%s' % port))
            key = '%s|%s|%s' % (port, model_name, instance)
            prev = cursor.get(key)
            tin, tout, nreq, latency, reset = metrics_delta(prev, counts, instance)
            # First scrape / new process: only credit the absolute counter when we
            # know the instance start, so already-counted receipts since then can
            # be subtracted. Otherwise just seed the cursor.
            if reset and not started:
                skipped['metrics_seeded_cursor'] += 1
                cursor[key] = dict(prompt=counts['prompt'], generation=counts['generation'],
                                   requests=counts.get('requests'), latency_sum=counts.get('latency_sum'),
                                   instance_id=instance, scraped_at=now)
                continue
            if reset:
                window_start = started
            else:
                window_start = (prev or {}).get('scraped_at') or (now - 120)
            already = already_fn(model_name, window_start, now) if already_fn else {'input': 0, 'output': 0}
            remain_in, remain_out = remain_after_already(tin, tout, already)
            cursor[key] = dict(prompt=counts['prompt'], generation=counts['generation'],
                               requests=counts.get('requests'), latency_sum=counts.get('latency_sum'),
                               instance_id=instance, scraped_at=now)
            if (tin or 0) <= 0 and (tout or 0) <= 0:
                skipped['metrics_zero_delta'] += 1
                continue
            if remain_in <= 0 and remain_out <= 0:
                skipped['metrics_already_counted'] += 1
                continue
            identity = dict(
                port=port, model=model_name, instance=instance,
                from_in=(None if reset or not prev else prev.get('prompt')),
                from_out=(None if reset or not prev else prev.get('generation')),
                to_in=counts['prompt'], to_out=counts['generation'], reset=reset,
            )
            dedupe = 'local-usage-v1:metrics:' + hashlib.sha256(
                json.dumps(identity, sort_keys=True).encode()
            ).hexdigest()
            yield dict(
                ts=now, model=model_name,
                endpoint='metrics:%s:%s/%s' % (cfg.get('kind') or 'server', port, cfg.get('name') or ''),
                input_tokens=remain_in, output_tokens=remain_out,
                duration_s=latency if latency and latency > 0 else None,
                eval_s=None, status=200, source='metrics-direct', dedupe=dedupe,
                request_count=(nreq if nreq and nreq > 0 else 1),
            )
    if not dry_run:
        (cursor_writer or write_json)(cursor_path, cursor)
