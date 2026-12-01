"""Read Hermes usage counters only; no prompts, messages, or inference routing."""
import hashlib,json,sqlite3,time,sys
from pathlib import Path
from urllib.parse import urlparse
BASE=Path.home()/'token-annihilation-dashboard'
def sync():
    src=sqlite3.connect('file:'+str(Path.home()/'.hermes/state.db')+'?mode=ro',uri=True)
    rows=src.execute('SELECT session_id,model,billing_provider,billing_base_url,billing_mode,task,api_call_count,input_tokens,output_tokens,last_seen,first_seen FROM session_model_usage').fetchall(); src.close()
    dst=sqlite3.connect(BASE/'stats.db',timeout=10)
    with dst:
        for row in rows:
            sid,model,provider,url,mode,task,calls,inp,out,last,first=row
            u=urlparse(url)
            # Direct Ollama only: proxied/cloud traffic is deliberately excluded.
            if u.hostname not in ('127.0.0.1','localhost') or u.port!=11434: continue
            if not inp and not out: continue
            key='hermes-direct:'+hashlib.sha256(json.dumps(row[:6]).encode()).hexdigest()
            dst.execute('''INSERT INTO requests(ts,model,endpoint,input_tokens,output_tokens,duration_s,eval_s,status,source,dedupe,request_count)
              VALUES(?,?,?,?,?,NULL,NULL,200,'hermes-direct',?,?) ON CONFLICT(dedupe) DO UPDATE SET
              ts=excluded.ts,input_tokens=excluded.input_tokens,output_tokens=excluded.output_tokens,request_count=excluded.request_count''',
              (last or first or time.time(),model,'hermes/session-usage',inp,out,key,calls))
    totals=dst.execute("SELECT count(*),sum(input_tokens),sum(output_tokens),sum(request_count) FROM requests WHERE source='hermes-direct'").fetchone(); dst.close()
    (BASE/'hermes-usage-sync-status.json').write_text(json.dumps({'updated':time.time(),'usage_records':totals[0],'input_tokens':totals[1],'output_tokens':totals[2],'api_calls':totals[3],'historical_day_allocation':'session/model aggregate attributed to last usage timestamp; not exact per-call history'}))
    return totals
if __name__=='__main__':
    if '--once' in sys.argv: print(sync())
    else:
        while True:
            try: sync()
            except Exception as e: print(type(e).__name__+': '+str(e),flush=True)
            time.sleep(30)
