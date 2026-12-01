#!/usr/bin/env python3
"""Behavior tests: run the importer CLI against temporary logs and SQLite databases."""
import json
from pathlib import Path
import sqlite3
import subprocess
import sys
import tempfile
import unittest

SCRIPT = Path(__file__).with_name('local_usage_sync.py')
SCHEMA = '''CREATE TABLE requests(id INTEGER PRIMARY KEY,ts REAL,model TEXT,endpoint TEXT,input_tokens INTEGER,output_tokens INTEGER,duration_s REAL,eval_s REAL,status INTEGER,source TEXT,dedupe TEXT UNIQUE,request_count INTEGER DEFAULT 1)'''


class ImporterTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.home = Path(self.temp.name)
        self.db = self.home/'stats.db'
        self.con = sqlite3.connect(self.db)
        self.addCleanup(self.con.close)
        self.con.execute(SCHEMA)
        self.con.commit()

    def put(self, path, data):
        p = self.home/path
        p.parent.mkdir(parents=True, exist_ok=True)
        p.write_text(json.dumps(data))

    def raw(self, name='one', **changes):
        d = dict(model='qwen3.8:27b',created_at='2026-11-10T18:00:00.123456789Z',prompt_eval_count=100,eval_count=20,total_duration=3_000_000_000,eval_duration=2_000_000_000)
        d.update(changes)
        base = 'share/evals/job-models-fixture/raw/'+name
        self.put(base+'/wire-1.response.json', d)
        self.put(base+'/wire-1.request.json', {'model':d['model']})
        return d

    def run_cli(self, *args):
        env = dict(**__import__('os').environ, LOCAL_USAGE_SYNC_LIVE='0')
        result = subprocess.run([sys.executable, str(SCRIPT),'--home',str(self.home),'--db',str(self.db),*args],capture_output=True,text=True,check=True,env=env)
        return json.loads(result.stdout)

    def test_actual_tokens_timing_and_repeated_runs(self):
        self.raw()
        self.assertEqual(self.run_cli()['inserted'], 1)
        self.assertEqual(self.con.execute('SELECT input_tokens,output_tokens,duration_s,eval_s,source FROM requests').fetchall(), [(100,20,3.0,2.0,'eval-direct')])
        second = self.run_cli()
        self.assertEqual((second['inserted'],second['updated'],second['unchanged']), (0,0,1))
        self.assertEqual(self.con.execute('SELECT count(*) FROM requests').fetchone()[0], 1)

    def test_dry_run_and_raw_copies_do_not_duplicate(self):
        self.raw(); self.raw('backup')
        dry = self.run_cli('--dry-run')
        self.assertEqual(dry['inserted'], 1)
        self.assertEqual(self.con.execute('SELECT count(*) FROM requests').fetchone()[0], 0)
        self.assertEqual(self.run_cli()['inserted'], 1)

    def test_missing_counts_or_timestamp_and_synthetic_data_not_imported(self):
        self.raw(eval_count=None)
        self.raw('no_time', created_at=None)
        self.raw('harness-selftest', created_at='2026-11-10T18:01:00Z')
        self.assertEqual(self.run_cli()['inserted'], 0)

    def test_proxy_overlap_is_not_counted_twice(self):
        self.raw()
        self.con.execute("INSERT INTO requests(ts,model,input_tokens,output_tokens,duration_s,source) VALUES(1794333598,'qwen3.8:27b',100,20,3,'proxy')")
        self.con.commit()
        self.assertEqual(self.run_cli()['inserted'], 0)
        self.assertEqual(self.con.execute('SELECT count(*) FROM requests').fetchone()[0], 1)

    def test_unknown_timing_stays_null(self):
        base = 'share/evals/hermes-tasks-fixture/raw/Qwen/a'
        self.put(base+'/response.json',dict(id='chatcmpl-1',created=1794333600,model='qwen3.8:27b',usage={'prompt_tokens':4,'completion_tokens':8}))
        self.put(base+'/request.json',{'model':'qwen3.8:27b'})
        self.run_cli()
        self.assertEqual(self.con.execute('SELECT duration_s,eval_s FROM requests').fetchone(), (None,None))

    def test_strata_batch_uses_reported_counts_and_generation_time(self):
        base = 'codexq/batch/batches/batch-one/jobs/a'
        self.put(base+'/editor-request-1.json',{'model':'qwen3.8-flash-next-iq3_s'})
        self.put(base+'/editor-response-1.json',dict(id='resp_1',created_at=1794333600,completed_at=1794333607,model='qwen3.8-flash-next-iq3_s',usage={'input_tokens':10,'output_tokens':30,'output_tokens_details':{'reasoning_tokens':20}},timings={'predicted_ms':5000}))
        self.run_cli()
        self.assertEqual(self.con.execute('SELECT input_tokens,output_tokens,duration_s,eval_s,source FROM requests').fetchone(), (10,30,7.0,5.0,'strata-direct'))

    def test_opencode_only_direct_local_never_cloud_or_proxy(self):
        path=self.home/'.local/share/opencode/opencode.db';path.parent.mkdir(parents=True)
        c=sqlite3.connect(path);c.execute('CREATE TABLE session_message(id TEXT,type TEXT,time_created INTEGER,data TEXT)')
        for i,pid in enumerate(['spark-local','spark-ollama','opencode']):
            c.execute('INSERT INTO session_message VALUES(?,?,?,?)',(str(i),'assistant',1794333600000,json.dumps(dict(model={'id':'qwen3.8:27b' if pid!='opencode' else 'deepseek','providerID':pid},tokens={'input':10,'output':20,'reasoning':5},time={'created':1794333600000,'completed':1794333602000}))))
        c.commit();c.close()
        self.put('.config/opencode/opencode.json',{'provider':{'spark-local':{'options':{'baseURL':'http://127.0.0.1:8080/v1'}},'spark-ollama':{'options':{'baseURL':'http://127.0.0.1:11435/v1'}}}})
        self.assertEqual(self.run_cli()['inserted'],1)
        self.assertEqual(self.con.execute('SELECT input_tokens,output_tokens,source,duration_s,eval_s FROM requests').fetchall(),[(10,25,'opencode-local',2.0,None)])



class ServerDiscoveryTests(unittest.TestCase):
    def test_tensorfold_container_names(self):
        from local_usage_servers import is_tensorfold_container
        self.assertTrue(is_tensorfold_container('qwen38-flash-next-tf', 'tensorfold-qwen38:v1.2.7'))
        self.assertTrue(is_tensorfold_container('tf-flash-fp4-serving', 'something'))
        self.assertTrue(is_tensorfold_container('eval-tf-133', 'tensorfold-qwen38:v1.3.3'))
        self.assertFalse(is_tensorfold_container('inkling-2-mini-diag-20261122', 'vllm/vllm-openai:inkling-2-mini'))
        self.assertFalse(is_tensorfold_container('postgres', 'postgres:16'))

    def test_prom_token_counters_tensorfold_and_vllm(self):
        from local_usage_servers import parse_prom, token_counters
        tf = """
# HELP tensorfold:prompt_tokens_total Prompt tokens of finished requests.
# TYPE tensorfold:prompt_tokens_total counter
tensorfold:prompt_tokens_total 9090
# TYPE tensorfold:prompt_tokens_cached_total counter
tensorfold:prompt_tokens_cached_total 1919
# TYPE tensorfold:generation_tokens_total counter
tensorfold:generation_tokens_total 1434
# TYPE tensorfold:generation_tokens_running gauge
tensorfold:generation_tokens_running 3
# TYPE tensorfold:request_latency_seconds histogram
tensorfold:request_latency_seconds_sum 28.1
tensorfold:request_latency_seconds_count 4
"""
        got = token_counters(parse_prom(tf))
        self.assertEqual(got['']['prompt'], 9090)
        self.assertEqual(got['']['generation'], 1434)
        self.assertEqual(got['']['requests'], 4)
        vllm = """
vllm:prompt_tokens_total{model_name="Inkling-2-Mini"} 100
vllm:generation_tokens_total{model_name="Inkling-2-Mini"} 20
"""
        got = token_counters(parse_prom(vllm))
        self.assertEqual(got['Inkling-2-Mini'], {'prompt': 100, 'generation': 20, 'requests': None, 'latency_sum': None})

    def test_metrics_delta_reset_and_remain(self):
        from local_usage_servers import metrics_delta, remain_after_already
        cur = dict(prompt=50, generation=10, requests=2, latency_sum=1.5)
        tin, tout, nreq, lat, reset = metrics_delta(None, cur, 'abc')
        self.assertEqual((tin, tout, reset), (50, 10, True))
        prev = dict(prompt=50, generation=10, requests=2, latency_sum=1.5, instance_id='abc')
        tin, tout, nreq, lat, reset = metrics_delta(prev, dict(prompt=80, generation=15, requests=3, latency_sum=2.0), 'abc')
        self.assertEqual((tin, tout, nreq, reset), (30, 5, 1, False))
        tin, tout, nreq, lat, reset = metrics_delta(prev, dict(prompt=7, generation=2, requests=1, latency_sum=0.2), 'abc')
        self.assertEqual((tin, tout, reset), (7, 2, True))
        tin, tout, nreq, lat, reset = metrics_delta(prev, dict(prompt=7, generation=2, requests=1, latency_sum=0.2), 'new')
        self.assertTrue(reset)
        self.assertEqual(remain_after_already(100, 20, {'input': 100, 'output': 20}), (0, 0))
        self.assertEqual(remain_after_already(100, 20, {'input': 40, 'output': 5}), (60, 15))

    def test_metrics_rows_dedup_and_idempotent_transition(self):
        from local_usage_servers import metrics_rows
        import collections
        from pathlib import Path
        skipped = collections.Counter()
        cursor = {}

        def discover():
            return {8000: {'kind': 'vllm', 'name': 'inkling', 'instance_id': 'c1', 'started_ts': 1000, 'metrics_path': '/metrics'}}

        def probe(port, cfg):
            return {'counters': {'Inkling-2-Mini': {'prompt': 100, 'generation': 20, 'requests': 2, 'latency_sum': 3.0}}, 'models': ['Inkling-2-Mini'], 'cfg': cfg}

        rows = list(metrics_rows(
            Path('/tmp'), skipped, dry_run=False, now=2000,
            already_fn=lambda *a: {'input': 0, 'output': 0},
            cursor=cursor, discover=discover, probe=probe,
            cursor_writer=lambda path, data: None,
            snapshot_writer=lambda path, data: None,
        ))
        self.assertEqual(len(rows), 1)
        self.assertEqual(rows[0]['source'], 'metrics-direct')
        self.assertEqual((rows[0]['input_tokens'], rows[0]['output_tokens']), (100, 20))
        rows2 = list(metrics_rows(
            Path('/tmp'), skipped, dry_run=False, now=2060,
            already_fn=lambda *a: {'input': 0, 'output': 0},
            cursor=cursor, discover=discover, probe=probe,
            cursor_writer=lambda path, data: None,
            snapshot_writer=lambda path, data: None,
        ))
        self.assertEqual(rows2, [])
        self.assertIn('metrics_zero_delta', skipped)
        skipped2 = collections.Counter()
        def probe2(port, cfg):
            return {'counters': {'Inkling-2-Mini': {'prompt': 130, 'generation': 25, 'requests': 3, 'latency_sum': 4.0}}, 'models': ['Inkling-2-Mini'], 'cfg': cfg}
        rows3 = list(metrics_rows(
            Path('/tmp'), skipped2, dry_run=False, now=2120,
            already_fn=lambda model, start, end: {'input': 30, 'output': 5},
            cursor=cursor, discover=discover, probe=probe2,
            cursor_writer=lambda path, data: None,
            snapshot_writer=lambda path, data: None,
        ))
        self.assertEqual(rows3, [])
        self.assertEqual(skipped2['metrics_already_counted'], 1)


class MetricsDirectCountOnceTests(unittest.TestCase):
    """Neon C2 (2026-11-29): metrics-direct stays (it counts calls that skip the proxies), but every
    token is counted exactly once: direct calls once, proxied calls (even ones straddling a scrape) once."""

    MODEL = 'Qwen3.8-Flash-Next'

    def setUp(self):
        sys.path.insert(0, str(SCRIPT.parent))
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.con = sqlite3.connect(Path(self.temp.name) / 'stats.db')
        self.addCleanup(self.con.close)
        self.con.execute(SCHEMA)
        self.cursor = {}
        self.counters = dict(prompt=0, generation=0, requests=0, latency_sum=0.0)

    def proxy_row(self, start, dur, tin, tout):
        # Proxy logs ts = request START, written when the request completes.
        self.con.execute("INSERT INTO requests(ts,model,endpoint,input_tokens,output_tokens,duration_s,status,source,dedupe) "
                         "VALUES(?,?,?,?,?,?,200,'proxy',?)", (start, self.MODEL, '/v1/chat/completions', tin, tout, dur, 'p%s' % start))

    def finish_on_server(self, tin, tout, dur):
        # Prometheus counters move when the server finishes the request.
        c = self.counters
        c['prompt'] += tin; c['generation'] += tout; c['requests'] += 1; c['latency_sum'] += dur

    def scrape(self, now):
        import collections
        from local_usage_servers import metrics_rows
        from local_usage_sync import already_counted
        counters = dict(self.counters)
        rows = list(metrics_rows(
            Path(self.temp.name), collections.Counter(), dry_run=False, now=now,
            already_fn=lambda model, s, e: already_counted(self.con, model, s, e),
            cursor=self.cursor,
            discover=lambda: {8888: {'kind': 'tensorfold', 'name': 'fp4', 'instance_id': 'tf1', 'started_ts': 900, 'metrics_path': '/metrics'}},
            probe=lambda port, cfg: {'counters': {self.MODEL: counters}, 'models': [self.MODEL], 'cfg': cfg},
            cursor_writer=lambda path, data: None, snapshot_writer=lambda path, data: None,
        ))
        for r in rows:  # what run() does with them
            self.con.execute("INSERT INTO requests(ts,model,endpoint,input_tokens,output_tokens,duration_s,status,source,dedupe,request_count) "
                             "VALUES(:ts,:model,:endpoint,:input_tokens,:output_tokens,:duration_s,:status,:source,:dedupe,:request_count)", r)
        return rows

    def totals(self, source=None):
        q = "SELECT COALESCE(SUM(input_tokens),0), COALESCE(SUM(output_tokens),0) FROM requests"
        return self.con.execute(q + (" WHERE source=?" if source else ""), ((source,) if source else ())).fetchone()

    def test_direct_call_that_skips_proxy_is_counted_exactly_once(self):
        self.scrape(1000)                      # seed: nothing served yet
        self.finish_on_server(100, 20, 4.0)    # direct :8888 call, no proxy receipt
        self.scrape(1120)
        self.scrape(1240)                      # no new traffic: must not re-add it
        self.scrape(1360)
        self.assertEqual(self.totals('metrics-direct'), (100, 20))
        self.assertEqual(self.totals(), (100, 20))

    def test_earlier_metrics_direct_row_does_not_offset_next_direct_call(self):
        self.scrape(1000)
        self.finish_on_server(100, 20, 4.0)
        self.scrape(1120)                      # metrics-direct row stamped ts=1120
        self.finish_on_server(30, 5, 1.0)      # second direct call in the next window
        self.scrape(1240)
        self.assertEqual(self.totals('metrics-direct'), (130, 25))

    def test_proxied_request_straddling_a_scrape_is_not_counted_twice(self):
        self.scrape(1000)
        # Proxied request starts at 1100 (before the 1120 scrape) and finishes at 1160 (after it).
        self.scrape(1120)                      # counters unchanged: still running
        self.finish_on_server(500, 50, 60.0)
        self.proxy_row(1100, 60.0, 500, 50)    # receipt lands at completion
        self.scrape(1240)
        self.scrape(1360)
        self.assertEqual(self.totals('metrics-direct'), (0, 0))
        self.assertEqual(self.totals(), (500, 50))

    def test_straddling_proxied_and_direct_call_in_same_window(self):
        self.scrape(1000)
        self.scrape(1120)
        self.finish_on_server(500, 50, 60.0); self.proxy_row(1100, 60.0, 500, 50)   # proxied, straddles 1120
        self.finish_on_server(70, 9, 2.0)                                           # direct, skips proxy
        self.scrape(1240)
        self.assertEqual(self.totals('metrics-direct'), (70, 9))
        self.assertEqual(self.totals(), (570, 59))

    def test_proxied_request_inside_one_window_not_counted_twice(self):
        self.scrape(1000)
        self.finish_on_server(200, 10, 5.0); self.proxy_row(1050, 5.0, 200, 10)
        self.scrape(1120)
        self.assertEqual(self.totals('metrics-direct'), (0, 0))
        self.assertEqual(self.totals(), (200, 10))


class TokenCounterFamilyTests(unittest.TestCase):
    def setUp(self):
        sys.path.insert(0, str(SCRIPT.parent))

    def test_tensorfold_duplicate_latency_histograms_not_summed(self):
        from local_usage_servers import token_counters
        parsed = [
            ('tensorfold:prompt_tokens_total', {}, 68060969.0),
            ('tensorfold:generation_tokens_total', {}, 1117661.0),
            ('tensorfold:request_latency_seconds_sum', {}, 22968.1),
            ('tensorfold:request_latency_seconds_count', {}, 1251.0),
            ('tensorfold:e2e_request_latency_seconds_sum', {}, 22968.1),
            ('tensorfold:e2e_request_latency_seconds_count', {}, 1251.0),
            ('tensorfold:requests_started_total', {}, 1251.0),
        ]
        c = token_counters(parsed)['']
        self.assertEqual((c['prompt'], c['generation'], c['requests']), (68060969, 1117661, 1251))
        self.assertAlmostEqual(c['latency_sum'], 22968.1)

    def test_same_family_across_labels_still_sums(self):
        from local_usage_servers import token_counters
        parsed = [
            ('vllm:prompt_tokens_total', {'model_name': 'm'}, 10.0),
            ('vllm:generation_tokens_total', {'model_name': 'm'}, 5.0),
            ('vllm:request_success_total', {'model_name': 'm', 'finished_reason': 'stop'}, 3.0),
            ('vllm:request_success_total', {'model_name': 'm', 'finished_reason': 'length'}, 1.0),
            ('vllm:e2e_request_latency_seconds_count', {'model_name': 'm'}, 4.0),
            ('vllm:e2e_request_latency_seconds_sum', {'model_name': 'm'}, 8.0),
        ]
        c = token_counters(parsed)['m']
        self.assertEqual(c['requests'], 4)
        self.assertAlmostEqual(c['latency_sum'], 8.0)


if __name__ == "__main__":
    unittest.main(verbosity=2)
