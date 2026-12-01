# Hermes direct usage accounting - November 6, 2026

Hermes connects directly to Ollama :11434, bypassing the old counting proxy. A read-only usage-counter importer now upserts direct-local Hermes session/model counters every 30 seconds; no conversation content is read. Proxy/cloud endpoints are excluded to prevent double counting. Stable keys make repeat imports idempotent. Request count uses reported api_call_count, not the number of aggregate records. No artificial timing/speed values are assigned.

Limitation: Hermes stores session/model aggregates, not per-call timestamps in this table. Daily attribution uses the aggregate's last usage timestamp; sessions crossing midnight can shift day totals. Lifetime token counts and API-call totals are the reported exact aggregates. Live counters update when Hermes persists usage, not token by token. ComfyUI images do not create language-model token counts.

Backups: token_annihilator.py.before-hermes-usage-20261106 and stats.before-hermes-usage-20261106.db. Stop/disable hermes-usage-sync.service and restore the Python backup to remove display integration; source-tagged imported rows are separate from existing proxy history. Do not restore the database blindly after new traffic arrives.
