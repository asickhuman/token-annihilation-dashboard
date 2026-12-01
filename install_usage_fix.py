from pathlib import Path
import sqlite3,shutil,py_compile,subprocess
b=Path.home()/'token-annihilation-dashboard'; p=b/'token_annihilator.py'
backup=b/'token_annihilator.py.before-hermes-usage-20261106'
assert not backup.exists(),'Patch already applied: inspect first'
shutil.copy2(p,backup)
c=sqlite3.connect(b/'stats.db'); dest=sqlite3.connect(b/'stats.before-hermes-usage-20261106.db'); c.backup(dest); dest.close()
cols=[r[1] for r in c.execute('PRAGMA table_info(requests)')]
if 'request_count' not in cols: c.execute('ALTER TABLE requests ADD COLUMN request_count INTEGER DEFAULT 1'); c.commit()
c.close()
s=p.read_text()
s=s.replace("source='proxy'", "source IN ('proxy','hermes-direct')")
s=s.replace('COUNT(*)','SUM(COALESCE(request_count,1))')
s=s.replace('source TEXT, dedupe TEXT UNIQUE)', 'source TEXT, dedupe TEXT UNIQUE, request_count INTEGER DEFAULT 1)')
p.write_text(s); py_compile.compile(str(p),doraise=True)
unit=Path.home()/'.config/systemd/user/hermes-usage-sync.service'
assert not unit.exists()
unit.write_text('''[Unit]
Description=Import direct Hermes usage into Spark dashboard
After=token-annihilator.service
[Service]
Type=simple
ExecStart=/usr/bin/python3 /home/asickhuman/token-annihilation-dashboard/hermes_usage_sync.py
Restart=on-failure
RestartSec=30
Nice=10
[Install]
WantedBy=default.target
''')
(b/'HERMES-USAGE.md').write_text('''# Hermes direct usage accounting - November 6, 2026

Hermes connects directly to Ollama :11434, bypassing the old counting proxy. A read-only usage-counter importer now upserts direct-local Hermes session/model counters every 30 seconds; no conversation content is read. Proxy/cloud endpoints are excluded to prevent double counting. Stable keys make repeat imports idempotent. Request count uses reported api_call_count, not the number of aggregate records. No artificial timing/speed values are assigned.

Limitation: Hermes stores session/model aggregates, not per-call timestamps in this table. Daily attribution uses the aggregate's last usage timestamp; sessions crossing midnight can shift day totals. Lifetime token counts and API-call totals are the reported exact aggregates. Live counters update when Hermes persists usage, not token by token. ComfyUI images do not create language-model token counts.

Backups: token_annihilator.py.before-hermes-usage-20261106 and stats.before-hermes-usage-20261106.db. Stop/disable hermes-usage-sync.service and restore the Python backup to remove display integration; source-tagged imported rows are separate from existing proxy history. Do not restore the database blindly after new traffic arrives.
''')
print('Patched accounting predicates and weighted request counts; backups retained.')
