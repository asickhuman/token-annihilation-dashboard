#!/usr/bin/env python3
"""Read-only deployment verification against live dashboard and pre-import backup."""
from datetime import datetime
import json
from pathlib import Path
import sqlite3
import subprocess
import urllib.request
from zoneinfo import ZoneInfo

h=Path.home();base=h/'token-annihilation-dashboard'
baseline=json.loads((base/'local-usage-baseline.json').read_text())
con=sqlite3.connect(f'file:{base}/stats.db?mode=ro',uri=True,timeout=1)
backup=sqlite3.connect(f'file:{baseline["backup"]}?mode=ro',uri=True,timeout=1)
original=backup.execute('SELECT * FROM requests ORDER BY id').fetchall()
ids=[r[0] for r in original]
current={r[0]:r for r in con.execute('SELECT * FROM requests')}
assert all(current.get(r[0])==r for r in original),'An original database row changed'
new=[r for k,r in current.items() if k not in set(ids)]
cols=[d[0] for d in con.execute('SELECT * FROM requests LIMIT 0').description]
source_col=cols.index('source')
assert all(r[source_col] in ('eval-direct','strata-direct','opencode-local') for r in new),'Unexpected added source'
assert not con.execute('SELECT dedupe,count(*) FROM requests WHERE dedupe IS NOT NULL GROUP BY dedupe HAVING count(*)>1').fetchall()
api=json.loads(urllib.request.urlopen('http://127.0.0.1:11480/api/stats?range=today',timeout=10).read())
report=dict(time=datetime.now(ZoneInfo('America/New_York')).isoformat(), backup=baseline['backup'],
            original_rows_unchanged=len(original),added_rows=len(new),duplicate_dedupe_keys=0,
            before_today=baseline['before_api_today'],after_today=api,
            recovered_by_day_source_model=con.execute("SELECT date(ts,'unixepoch','localtime'),source,model,count(*),sum(input_tokens),sum(output_tokens),sum(input_tokens+output_tokens),count(duration_s),count(eval_s) FROM requests WHERE source IN ('eval-direct','strata-direct','opencode-local') GROUP BY 1,2,3 ORDER BY 1,2,3").fetchall(),
            after_by_day_model=con.execute("SELECT date(ts,'unixepoch','localtime'),model,sum(input_tokens),sum(output_tokens),sum(input_tokens+output_tokens),sum(request_count) FROM requests WHERE date(ts,'unixepoch','localtime')>='2026-11-09' GROUP BY 1,2 ORDER BY 1,2").fetchall(),
            decode_rate_inputs_today=con.execute("SELECT SUM(output_tokens),SUM(eval_s),SUM(output_tokens)/SUM(eval_s) FROM requests WHERE date(ts,'unixepoch','localtime')='2026-11-10' AND eval_s>0 AND output_tokens>0").fetchone(),
            service=subprocess.run(['systemctl','--user','show','local-usage-sync.service','-p','Result','-p','ExecMainStartTimestamp','-p','ExecMainExitTimestamp','-p','ExecMainStatus'],capture_output=True,text=True,check=True).stdout,
            timer=subprocess.run(['systemctl','--user','show','local-usage-sync.timer','-p','ActiveState','-p','UnitFileState','-p','LastTriggerUSec'],capture_output=True,text=True,check=True).stdout)
assert api['local_tot']>baseline['before_api_today']['local_tot']
assert api['local_tot']==sum(row[4] for row in report['after_by_day_model'] if row[0]==datetime.now(ZoneInfo('America/New_York')).date().isoformat())
text=json.dumps(report,indent=2)+'\n';(base/'local-usage-verification.json').write_text(text);print(text,end='')
