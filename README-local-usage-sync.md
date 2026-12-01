# Local usage sync

Installed 2026-11-10, America/New_York (EST). Python standard library only. This is a
reader of saved usage receipts, NOT a network interceptor or a model launcher.
It never changes routing, models, Hermes, Strata, or cloud accounting/cadence.

## Run / disable

- Script: `~/token-annihilation-dashboard/local_usage_sync.py`
- Preview: `python3 ~/token-annihilation-dashboard/local_usage_sync.py --dry-run`
- Import: `python3 ~/token-annihilation-dashboard/local_usage_sync.py`
- Tests: `python3 ~/token-annihilation-dashboard/test_local_usage_sync.py`
- Units: `~/.config/systemd/user/local-usage-sync.service` and
  `~/.config/systemd/user/local-usage-sync.timer`
- Timer: enabled, starts on activation if boot+30 seconds already passed, then
  every 2 minutes (up to 5 seconds scheduling accuracy), including overnight.
  This is cheap local accounting of overnight Spark jobs, not an alert routine.
- Inspect: `systemctl --user status local-usage-sync.timer` and
  `journalctl --user -u local-usage-sync.service`
- Disable future runs: `systemctl --user disable --now local-usage-sync.timer`
  Existing imported history remains. It does not stop any model or other unit.
- Last timer report: `local-usage-last-run.json` next to this README.

## Backup and evidence

SQLite online backup, before any imports:
`~/token-annihilation-dashboard/stats.before-local-sync-20261110-202013.db`

Baseline: `local-usage-baseline.json`. First import and immediate idempotence check:
`local-usage-first-run.json` and `local-usage-second-run.json`. The first import
inserted 363 requests. The second inserted/updated zero; all 363 were unchanged.
Further real batch replies can arrive while the timer is running, so later row
counts can legitimately rise. Do not restore the old DB over a running dashboard;
it would also discard subsequent legitimate proxy records.

## Counted receipts (backfill starts Nov 9 at 00:00 EST)

1. `~/share/evals/job-models-*/.../raw/**/wire-*.response.json`,
   `hermes-tasks-*/.../raw/**/response.json`, and
   `hermes-qwen-half-*/.../turn-*-response.json`: source `eval-direct`.
   These audited harness families call native Ollama :11434 or Strata :8080.
   Both success and failed-test inference count if the provider supplied complete
   input/output token usage. Cold/warm calibration requests count too.
   Native response `prompt_eval_count`/`eval_count`, or OpenAI usage fields/SSE
   final usage are authoritative. Paired request files establish provenance;
   checkpoints/results supply actual recorded wall duration where available.
2. `~/codexq/batch/batches/*/jobs/*/editor-response-*.json` with paired
   editor-request: source `strata-direct`. The bounded editor uses local Strata
   and saves full response usage, created/completed timestamps, and timings.
3. OpenCode `~/.local/share/opencode/opencode.db`, `session_message` assistant
   rows: source `opencode-local` ONLY for explicit local providers
   `spark-local`, `spark-ollama`, or `ollama`, and a configured loopback direct
   URL on :8080 or :11434. Cloud/DeepSeek never imported. Current OpenCode
   providers point to counting proxies :11436/:11435, so these are excluded.
   There were zero assistant message records dated Nov 9 onward at audit time.
   The dashboard classifies local OpenCode but does not independently add that
   bucket to its current totals. Proxy-routed OpenCode must still not be re-added.

Global serving-model attribution uses the response's model; all Strata Flash
receipts use `qwen3.8-flash-next-iq3_s`. Exact input/output counts are used;
missing counts/timestamps are not zero-filled or estimated. OpenAI/Ollama output
counts already include reasoning; it is not re-added. OpenCode separately stored
reasoning is included consistently with the dashboard's OpenCode accounting.

## Deduplication and timing

Stable keys identify serving model + response ID + provider timestamp, or native
Ollama serving model + exact created_at. Copies in backup directories collapse to
the same key. OpenCode keys use assistant-message IDs. Summaries, result totals,
synthetic selftests, baseline proxy evals, and snapshots are not separately added.
The DB UNIQUE dedupe constraint plus single-row upserts makes reruns idempotent.
Existing overlapping proxy receipts are conservatively excluded. A file lock
prevents overlapping importer processes; SQLite waits at most 1 second for a lock
and commits one row at a time. A failed/partial source file is retried next run.

`duration_s`: recorded request wall elapsed, native total_duration, or explicit
response completed_at-created_at. `eval_s`: native eval_duration nanoseconds / 1e9
or Strata timings.predicted_ms / 1000, NEVER the whole request elapsed. Missing
timing stays NULL. Qwen64's OpenAI/SSE eval responses expose wall duration but no
actual generation duration, so they contribute tokens but not decode-speed data.

The existing dashboard speed aggregate uses SUM(output_tokens)/SUM(eval_s) for
rows with eval_s>0/output_tokens>0. It is not a live instantaneous-rate probe.
Dashboard UI/peak indicator changes are deliberately out of scope here.


## Local model servers (from Nov 22 2026)

The same timer also discovers local model servers and scrapes their Prometheus
`/metrics` token counters as deltas (source `metrics-direct`). This is still a
reader: it only does GET requests, never changes routing, and never starts or
stops a model.

Counted going forward, in addition to the receipts above:

1. TensorFold `/metrics` on :8888 (live FP4) and :8890 when an eval server is up.
   Per-request `[tensorfold] done` docker logs are still imported as
   `tensorfold-direct` (model `Qwen3.8-Flash-Next`). The live container is
   `qwen38-flash-next-tf` as well as `tf-*` / `*tensorfold*` names. Logs are
   spooled so they survive container removal.
2. vLLM (and other OpenAI-compatible servers) `/metrics` on published Docker
   ports, including Inkling on :8000 when that eval container is running.
3. Any other loopback server listed in `~/.token-annihilator/local-servers.json`,
   or automatically found because it uses a known serving port (8000, 8080,
   8888, 8890, 11434) or a Docker published port, and exposes prompt/generation
   token counters on `/metrics`.

Dedup: counting proxies `:11435` (Ollama), `:8889` (FP4), and `:11436` (Strata)
are never scraped. Their traffic is already `source=proxy` in `stats.db`.
Metrics deltas subtract tokens already recorded for the same model in the scrape
window (proxy rows, TensorFold logs, eval/batch receipts). Counter resets
(container restarts) start a new baseline; if Docker `StartedAt` is known, the
absolute counter since start is credited minus already-recorded receipts,
otherwise the cursor is seeded and only later deltas are imported.

Dashboard totals (hero, ranges, tach, per-model) include `metrics-direct` via
`token_annihilator.LOCAL_SOURCES`.

### Registering a new server

Auto-discovery covers known ports and Docker-published ports. To register a
server on some other port, write `~/.token-annihilator/local-servers.json`:

```json
{
  "servers": {
    "8890": {
      "kind": "tensorfold",
      "model": "Qwen3.8-Flash-Next",
      "metrics_path": "/metrics",
      "enabled": true
    }
  }
}
```

Each run writes what it found to `~/.token-annihilator/local-servers-discovered.json`,
including this same how-to. Set `"enabled": false` in the registry to ignore a port.
Cursor state for idempotent deltas is `~/.token-annihilator/metrics-cursor.json`.

### Still uncounted

- Direct Ollama `:11434` calls that bypass `:11435` and leave no eval/OpenCode
  receipt: Ollama does not expose a usable token counter on `/metrics`.
- Inference with no saved receipt and no Prometheus token counters.
- History from before a TensorFold container existed, if its logs were not
  spooled and no proxy row was written.

## Recoverability limits / left uncounted

- Older failed ephemeral Codex batch agent runs (e.g. batch-20261110-192736-022d7c)
  retained tool/error logs but no turn.completed usage receipts. --ephemeral
  retained no session rollout records. Their inference totals cannot be recovered
  safely from those logs. Context-window error prompt sizes are NOT usage counts.
- Strata `~/.local/state/strata/launch/*.engine.log` records genuine token counts
  and generation durations, but request lines lack per-request timestamps/IDs.
  Server logs have thinking/answering progress and no complete usage receipts.
  These overlap eval/proxy/batch traffic and cannot safely be attributed to day
  and deduplicated; not imported. Launch timestamps/file mtimes are not substituted.
- Ollama journal includes timestamped slot prompt/eval timing lines, but these are
  partial prompt processing/cached deltas, lack reliable serving-model/request-ID
  attribution, and overlap existing Hermes aggregates and raw eval responses.
  They are not a safe additional ledger and are not imported.
- Vault `~/obsidian-vault/output/jobs/` and batch status/events are job summaries,
  not independent token receipts. Test fixtures/dry runs used no model and are
  not treated as missing production inference.
- Historical inference without saved complete usage cannot be reconstructed.
  Future calls whose clients do not save receipts will remain absent. This timer
  makes supported saved receipts current; it does not magically count every
  arbitrary direct call. Do not describe recovered totals as complete Spark use.
