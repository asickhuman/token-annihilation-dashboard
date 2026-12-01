#!/usr/bin/env python3
"""Import timestamped, provider-reported local usage; never call a model/API."""
import argparse
import os
import collections
from datetime import datetime
import fcntl
import hashlib
import json
import re
import subprocess
import math
from pathlib import Path
import sqlite3
import sys
from urllib.parse import urlparse
from zoneinfo import ZoneInfo

from local_usage_servers import (
    is_tensorfold_container,
    metrics_rows,
    model_aliases,
)

def live_collectors_enabled():
    # Tests set LOCAL_USAGE_SYNC_LIVE=0 so they do not read the machine's Docker/metrics.
    return os.environ.get('LOCAL_USAGE_SYNC_LIVE', '1') != '0'

ET = ZoneInfo('America/New_York')
FLASH = 'qwen3.8-flash-next-iq3_s'
# Keep in sync with token_annihilator.LOCAL_SOURCES (dashboard allowlist).
LOCAL_SOURCE_TAGS = (
    'proxy', 'hermes-direct', 'eval-direct', 'strata-direct',
    'opencode-local', 'tensorfold-direct', 'metrics-direct',
)
TAGS = ('eval-direct', 'strata-direct', 'opencode-local', 'tensorfold-direct', 'metrics-direct')
CUTOFF = datetime(2026, 11, 9, tzinfo=ET).timestamp()
EVAL_FAMILIES = ('job-models-', 'hermes-qwen-half-', 'hermes-tasks-')


def read_json(path):
    try:
        return json.loads(path.read_text())
    except (OSError, ValueError):
        return None


def seconds(value):
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        return None
    return float(value) if math.isfinite(value) and value >= 0 else None


def tokens(value):
    return value if isinstance(value, int) and not isinstance(value, bool) and value >= 0 else None


def timestamp(value):
    if isinstance(value, (float, int)) and not isinstance(value, bool):
        return seconds(value)
    if isinstance(value, str):
        try:
            dt = datetime.fromisoformat(value.replace('Z', '+00:00'))
            return dt.timestamp() if dt.tzinfo else None
        except ValueError:
            pass
    return None


def canon(model):
    if str(model).lower() in ('qwen3.8-flash-next', 'flash-iq3_s', FLASH):
        return FLASH
    return model


def first(*values):
    return next((v for v in values if v is not None), None)


def response_row(data, request, metadata, source, path, skipped):
    if not isinstance(data, dict):
        skipped['invalid_json'] += 1
        return None
    request = request if isinstance(request, dict) else {}
    metadata = metadata if isinstance(metadata, dict) else {}
    chunks = [c for c in data.get('chunks', []) if isinstance(c, dict)]
    native = 'prompt_eval_count' in data or 'eval_count' in data
    head = next((c for c in chunks if c.get('id')), data)
    model = first(data.get('model'), head.get('model'), request.get('model'))
    if not model:
        skipped['no_serving_model'] += 1
        return None
    model = canon(model)
    if native:
        tin, tout = tokens(data.get('prompt_eval_count')), tokens(data.get('eval_count'))
    else:
        usage = data.get('usage') or next((c['usage'] for c in reversed(chunks) if c.get('usage')), {})
        tin = tokens(first(usage.get('prompt_tokens'), usage.get('input_tokens')))
        tout = tokens(first(usage.get('completion_tokens'), usage.get('output_tokens')))
    # Missing is not zero. Do not count partial/error/progress records as completed usage.
    if tin is None or tout is None:
        skipped['no_complete_token_counts'] += 1
        return None
    raw_time = first(data.get('created_at'), head.get('created'), data.get('started'), metadata.get('started'))
    ts = timestamp(raw_time)
    if ts is None:
        skipped['no_timestamp'] += 1
        return None
    if ts < CUTOFF:
        skipped['before_2026_11_09'] += 1
        return None
    if ts > datetime.now(ET).timestamp() + 300:
        skipped['future_timestamp'] += 1
        return None
    duration = first(seconds(data.get('elapsed_s')), seconds(metadata.get('elapsed_s')), seconds(metadata.get('wall_s')))
    if duration is None and seconds(data.get('total_duration')) is not None:
        duration = data['total_duration'] / 1e9
    if duration is None:
        start, end = timestamp(data.get('created_at')), timestamp(data.get('completed_at'))
        if start is not None and end is not None and end >= start:
            duration = end - start
    eval_s = None
    if native and seconds(data.get('eval_duration')) is not None:
        eval_s = data['eval_duration'] / 1e9
    timings = data.get('timings') or {}
    if not native and seconds(timings.get('predicted_ms')) is not None:
        eval_s = timings['predicted_ms'] / 1000
    # Output token counts already include reasoning for both Ollama/OpenAI; never add it twice.
    response_id = head.get('id')
    if response_id:
        identity = ['openai', model, response_id, head.get('created', data.get('created_at'))]
    elif native and data.get('created_at'):
        identity = ['ollama', model, data['created_at']]
    else:
        skipped['no_stable_request_identity'] += 1
        return None
    dedupe = 'local-usage-v1:' + hashlib.sha256(json.dumps(identity, sort_keys=True).encode()).hexdigest()
    return dict(ts=ts, model=model, endpoint='direct:'+str(path), input_tokens=tin,
                output_tokens=tout, duration_s=duration, eval_s=eval_s, status=200,
                source=source, dedupe=dedupe, request_count=1)


def eval_rows(home, skipped):
    base = home/'share/evals'
    if not base.exists():
        return
    for root in sorted(base.iterdir()):
        if not root.is_dir() or not root.name.startswith(EVAL_FAMILIES):
            continue
        # Explicitly supported direct-backend harness families; proxy baseline runner excluded.
        for p in sorted(root.rglob('*response.json')):
            if any(s in ('sources', 'fixtures') or 'selftest' in s for s in p.relative_to(root).parts):
                continue
            d = read_json(p)
            if p.name.startswith('wire-'):
                req = p.with_name(p.name.replace('.response.', '.request.'))
                try:
                    attempt = int(p.name.split('-')[1].split('.')[0])
                except ValueError:
                    continue
                checkpoint = read_json(p.parent/'checkpoint.json')
                meta = next((a for a in checkpoint if isinstance(a, dict) and a.get('attempt') == attempt), {}) if isinstance(checkpoint, list) else {}
            elif p.name.startswith('turn-'):
                req = p.with_name(p.name.replace('-response.', '-request.'))
                meta = {}
            elif p.name == 'response.json':
                req = p.with_name('request.json')
                meta = read_json(p.parent/'result.json')
            else:
                # Model-load responses have no per-inference usage and are deliberately ignored.
                continue
            if not req.is_file():
                skipped['eval_missing_request_provenance'] += 1
                continue
            row = response_row(d, read_json(req), meta, 'eval-direct', p.relative_to(home), skipped)
            if row:
                yield row


def batch_rows(home, skipped):
    # Existing bounded editor enforces loopback Strata; raw provider responses retained per attempt.
    base = home/'codexq/batch/batches'
    if not base.exists():
        return
    for p in sorted(base.glob('*/jobs/*/editor-response-*.json')):
        req = p.with_name(p.name.replace('editor-response-', 'editor-request-'))
        if not req.is_file():
            skipped['batch_missing_request_provenance'] += 1
            continue
        row = response_row(read_json(p), read_json(req), {}, 'strata-direct', p.relative_to(home), skipped)
        if row and row['model'] == FLASH:
            yield row
        elif row:
            skipped['batch_unexpected_serving_model'] += 1


def opencode_rows(home, skipped):
    path = home/'.local/share/opencode/opencode.db'
    if not path.exists():
        return
    config = read_json(home/'.config/opencode/opencode.json') or {}
    providers = config.get('provider', {})
    con = sqlite3.connect(f'file:{path}?mode=ro', uri=True, timeout=1)
    try:
        rows = con.execute("SELECT id,time_created,data FROM session_message WHERE type='assistant' AND time_created>=?", (CUTOFF*1000,)).fetchall()
    finally:
        con.close()
    for mid, tc, raw in rows:
        try:
            d = json.loads(raw)
        except ValueError:
            skipped['opencode_invalid_json'] += 1
            continue
        model = d.get('model') or {}
        if not isinstance(model, dict):
            skipped['opencode_no_explicit_local_provider'] += 1
            continue
        pid, name = model.get('providerID', ''), model.get('id', '')
        # Name alone (e.g. qwen through a cloud provider) never establishes locality.
        if pid not in ('spark-local', 'spark-ollama', 'ollama'):
            skipped['opencode_cloud_or_unknown_provider'] += 1
            continue
        url = ((providers.get(pid) or {}).get('options') or {}).get('baseURL', '')
        u = urlparse(url)
        if u.hostname not in ('127.0.0.1', 'localhost', '::1') or u.port not in (8080, 11434):
            skipped['opencode_proxy_or_unknown_route'] += 1
            continue
        usage = d.get('tokens') or {}
        tin, tout = tokens(usage.get('input')), tokens(usage.get('output'))
        reasoning = tokens(usage.get('reasoning'))
        if tin is None or tout is None:
            skipped['opencode_missing_counts'] += 1
            continue
        # OpenCode stores reasoning separately; consistent with dashboard's per-message accounting.
        tout += reasoning or 0
        times = d.get('time') or {}
        start, end = seconds(times.get('created')), seconds(times.get('completed'))
        duration = (end-start)/1000 if start is not None and end is not None and end >= start else None
        yield dict(ts=tc/1000, model=canon(name), endpoint='direct:opencode/session_message/'+mid,
                   input_tokens=tin, output_tokens=tout, duration_s=duration, eval_s=None,
                   status=200, source='opencode-local', dedupe='local-usage-v1:opencode:'+mid, request_count=1)

TF_RE = re.compile(r'^(\S+) \[tensorfold\] done (\S+) prompt=(\d+) cached=(\d+) .*?tokens=(\d+) .*?decode=([\d.]+) elapsed=([\d.]+)')


def tensorfold_rows(home, skipped):
    # TensorFold containers are removed per batch, so spool each finished request to disk.
    spool = home/'.token-annihilator/tensorfold-usage.jsonl'
    seen = {}
    if spool.exists():
        for line in spool.read_text().splitlines():
            try:
                r = json.loads(line); seen[r['id']] = r
            except (ValueError, KeyError):
                skipped['tensorfold_bad_spool_line'] += 1
    new = []
    listing = []
    if live_collectors_enabled():
        try:
            listing = subprocess.run(
                ['docker', 'ps', '-a', '--format', '{{.Names}}|{{.Image}}'],
                capture_output=True, text=True, timeout=20,
            ).stdout.splitlines()
        except Exception:
            listing = []
            skipped['tensorfold_docker_unavailable'] += 1
    for raw in listing:
        name, _, image = raw.partition('|')
        if not name or not is_tensorfold_container(name, image):
            continue
        try:
            out = subprocess.run(['docker', 'logs', '-t', name], capture_output=True, text=True, timeout=60)
        except Exception:
            skipped['tensorfold_log_read_failed'] += 1
            continue
        for line in (out.stdout + out.stderr).splitlines():
            m = TF_RE.match(line)
            if not m or m.group(2) in seen:
                continue
            stamp = m.group(1).rstrip('Z')
            stamp = stamp[:26] + '+00:00'
            try:
                ts = datetime.fromisoformat(stamp).timestamp()
            except ValueError:
                skipped['tensorfold_bad_time'] += 1
                continue
            r = dict(id=m.group(2), ts=ts, prompt=int(m.group(3)), cached=int(m.group(4)), out=int(m.group(5)),
                     decode=float(m.group(6)), elapsed=float(m.group(7)), container=name)
            seen[r['id']] = r; new.append(r)
    if new:
        spool.parent.mkdir(parents=True, exist_ok=True)
        with spool.open('a') as f:
            for r in new:
                f.write(json.dumps(r, sort_keys=True) + '\n')
    for r in seen.values():
        # Full prompt counts as input, same as Strata/Ollama traffic (cached prefix included).
        # Nov 24: Inkling 2 Mini TensorFold container logs the same done line; label it by container.
        model = 'Inkling-2-Mini' if 'inkling' in (r.get('container') or '').lower() else 'Qwen3.8-Flash-Next'
        yield dict(ts=r['ts'], model=model, endpoint='direct:tensorfold/' + r.get('container', '?'),
                   input_tokens=r['prompt'], output_tokens=r['out'], duration_s=r['elapsed'],
                   eval_s=r['decode'] if r['decode'] > 0 else None, status=200, source='tensorfold-direct',
                   dedupe='local-usage-v1:tensorfold:' + r['id'], request_count=1)


def proxy_overlap(row, existing):
    # Proxy timestamps are request starts. Native receipts may use response completion timestamps.
    # Missing proxy counts are treated conservatively; uncertain overlaps are omitted, not added.
    span = row['duration_s'] or 0
    near = lambda e: row['ts']-span-3 <= e[0]+(e[4] or 0) and e[0] <= row['ts']+span+3
    if row['source'] == 'tensorfold-direct':
        # TensorFold proxy rows carry the request model name; match on timing. Prefer a proxy row
        # still missing counts (filled from this log row by run()), else any overlapping proxy row.
        # Exact count match first (copy decode time onto it), then a count-less row to fill, else just skip.
        for e in existing:
            if near(e) and e[2] == row['input_tokens'] and e[3] == row['output_tokens']:
                return e
        for e in existing:
            if near(e) and (e[2] is None or e[3] is None):
                return e
        for e in existing:
            if near(e):
                return True
        return False
    for e in existing:
        ts, model, tin, tout, dur = e[:5]
        if canon(model) != row['model']:
            continue
        if near(e):
            if (tin is None or tout is None) or (tin == row['input_tokens'] and tout == row['output_tokens']):
                return True
    return False


# Sources whose ts is already the completion time (log line written when the request finished).
COMPLETION_TS_SOURCES = ('tensorfold-direct',)
# Receipts that can offset a /metrics delta. metrics-direct rows are derived from the counters
# themselves, so they never offset a later delta (that used to subtract the previous window again).
OFFSET_SOURCE_TAGS = tuple(t for t in LOCAL_SOURCE_TAGS if t != 'metrics-direct')
FIN_SQL = ("(CASE WHEN source IN (%s) THEN ts ELSE ts + COALESCE(duration_s, 0) END)"
           % ",".join("'%s'" % s for s in COMPLETION_TS_SOURCES))


def completion_ts(row):
    """When the server finished the request, which is when Prometheus counters move.
    Proxy/receipt rows record ts = request start, so add duration_s (Neon C2a, 2026-11-29)."""
    if row.get('source') in COMPLETION_TS_SOURCES:
        return row['ts']
    return row['ts'] + (row.get('duration_s') or 0)


def already_counted(con, model, start_ts, end_ts, extra_rows=()):
    """Tokens already recorded by receipts for requests that COMPLETED in (start_ts, end_ts].

    A /metrics delta between two scrapes covers exactly the requests that finished in that
    half-open window, so receipts are matched on completion time, not start time. A request
    that starts before a scrape and ends after it is therefore offset in exactly one window."""
    tin = tout = 0
    aliases = model_aliases(model)
    for alias in aliases:
        r = con.execute(
            "SELECT COALESCE(SUM(input_tokens),0), COALESCE(SUM(output_tokens),0) FROM requests "
            "WHERE " + FIN_SQL + ">? AND " + FIN_SQL + "<=? AND source IN (%s) AND model=?"
            % ",".join("'%s'" % s for s in OFFSET_SOURCE_TAGS),
            (start_ts, end_ts, alias),
        ).fetchone()
        tin += int(r[0] or 0)
        tout += int(r[1] or 0)
    for row in extra_rows:
        if row.get('source') == 'metrics-direct':
            continue
        if not (start_ts < completion_ts(row) <= end_ts):
            continue
        if row['model'] in aliases:
            tin += row['input_tokens'] or 0
            tout += row['output_tokens'] or 0
    return dict(input=tin, output=tout)


def run(home, db_path, dry_run=False):
    skipped = collections.Counter()
    candidates = {}
    for row in (*eval_rows(home, skipped), *batch_rows(home, skipped), *opencode_rows(home, skipped), *tensorfold_rows(home, skipped)):
        old = candidates.get(row['dedupe'])
        if old:
            skipped['duplicate_raw_copy'] += 1
            # Preserve richer timing when an early backup copy lacks it.
            for key in ('duration_s', 'eval_s'):
                if old[key] is None:
                    old[key] = row[key]
        else:
            candidates[row['dedupe']] = row
    con = sqlite3.connect(f'file:{db_path}?mode={"ro" if dry_run else "rw"}', uri=True, timeout=1)
    con.execute('PRAGMA busy_timeout=1000')
    recent_proxy = [list(r) for r in con.execute("SELECT ts,model,input_tokens,output_tokens,duration_s,eval_s FROM requests WHERE source='proxy' AND ts>=?", (CUTOFF-86400,)).fetchall()]
    inserted = updated = unchanged = 0
    groups = collections.defaultdict(lambda: dict(requests=0, input=0, output=0, tokens=0, with_duration=0, with_eval_s=0))
    sql = (
        "INSERT INTO requests(ts,model,endpoint,input_tokens,output_tokens,duration_s,eval_s,status,source,dedupe,request_count) "
        "VALUES(:ts,:model,:endpoint,:input_tokens,:output_tokens,:duration_s,:eval_s,:status,:source,:dedupe,:request_count) "
        "ON CONFLICT(dedupe) DO UPDATE SET duration_s=COALESCE(excluded.duration_s,requests.duration_s), "
        "eval_s=COALESCE(excluded.eval_s,requests.eval_s) "
        "WHERE (excluded.duration_s IS NOT NULL AND requests.duration_s IS NOT excluded.duration_s) "
        "OR (excluded.eval_s IS NOT NULL AND requests.eval_s IS NOT excluded.eval_s)"
    )
    try:
        kept = {}
        for row in candidates.values():
            hit = proxy_overlap(row, recent_proxy)
            if hit:
                skipped['already_proxy_or_ambiguous_overlap'] += 1
                # The proxy can't see TensorFold decode time; copy it from the server log so the speed dial counts FP4.
                # It also fills token counts on proxy rows that missed them (e.g. Responses API streams before Nov 16 fix).
                if row['source'] == 'tensorfold-direct' and not dry_run and hit is not True:
                    # Only write when something would change (was ~5.7k no-op transactions per run; Neon H5).
                    if hit[2] is None or hit[3] is None or hit[5] != row['eval_s']:
                        with con:
                            con.execute("UPDATE requests SET input_tokens=COALESCE(input_tokens,?), output_tokens=COALESCE(output_tokens,?), eval_s=? WHERE source='proxy' AND ts=?",
                                        (row['input_tokens'], row['output_tokens'], row['eval_s'], hit[0]))
                        hit[2] = hit[2] if hit[2] is not None else row['input_tokens']
                        hit[3] = hit[3] if hit[3] is not None else row['output_tokens']
                        hit[5] = row['eval_s']
                        skipped['tensorfold_filled_proxy_row'] += 1
                    else:
                        skipped['tensorfold_proxy_row_already_filled'] += 1
                continue
            kept[row['dedupe']] = row
        candidates = kept

        def already(model, start_ts, end_ts):
            return already_counted(con, model, start_ts, end_ts, extra_rows=candidates.values())

        if live_collectors_enabled():
            for row in metrics_rows(home, skipped, dry_run=dry_run, already_fn=already):
                if row['dedupe'] in candidates:
                    skipped['duplicate_raw_copy'] += 1
                else:
                    candidates[row['dedupe']] = row

        for row in candidates.values():
            key = '|'.join((datetime.fromtimestamp(row['ts'], ET).date().isoformat(), row['source'], row['model']))
            g = groups[key]
            nreq = row.get('request_count') or 1
            for k, v in [('requests', nreq), ('input', row['input_tokens']), ('output', row['output_tokens']),
                         ('tokens', row['input_tokens']+row['output_tokens']),
                         ('with_duration', 1 if row['duration_s'] is not None else 0),
                         ('with_eval_s', 1 if row['eval_s'] is not None else 0)]:
                g[k] += v
            old = con.execute('SELECT duration_s,eval_s FROM requests WHERE dedupe=?', (row['dedupe'],)).fetchone()
            if dry_run:
                inserted += old is None
                unchanged += old is not None
            else:
                # Single-row transactions: short locks alongside dashboard writes.
                with con:
                    cur = con.execute(sql, row)
                if old is None:
                    inserted += 1
                elif cur.rowcount:
                    updated += 1
                else:
                    unchanged += 1
    finally:
        con.close()
    return dict(time=datetime.now(ET).isoformat(), dry_run=dry_run, inserted=inserted, updated=updated,
                unchanged=unchanged, unique_candidates=len(candidates), skipped=dict(skipped), recovered=dict(groups))


def main():
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument('--home', type=Path, default=Path.home())
    ap.add_argument('--db', type=Path)
    ap.add_argument('--dry-run', action='store_true')
    ap.add_argument('--report', type=Path)
    args = ap.parse_args()
    target = args.db or args.home/'token-annihilation-dashboard/stats.db'
    lock = target.with_name('local_usage_sync.lock')
    with lock.open('a') as f:
        try:
            fcntl.flock(f, fcntl.LOCK_EX|fcntl.LOCK_NB)
        except BlockingIOError:
            print(json.dumps({'skipped': 'another importer is running'}))
            return
        result = run(args.home, target, args.dry_run)
        text = json.dumps(result, indent=2, sort_keys=True)+'\n'
        if args.report:
            temp = args.report.with_suffix('.tmp')
            temp.write_text(text)
            temp.replace(args.report)
        print(text, end='')


if __name__ == '__main__':
    main()
