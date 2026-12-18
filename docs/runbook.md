# DataBridge Operations Runbook

## Job State Machine

```mermaid
stateDiagram-v2
  [*] --> queued
  queued --> running: Worker claims (SKIP LOCKED)
  queued --> canceled: Cancel API/CLI
  running --> completed: All batches + reconciliation passed (0 rejects)
  running --> completed_with_rejections: Passed with quarantined rejects
  running --> failed: Error or reconciliation mismatch
  running --> cancel_requested: Cancel API/CLI
  cancel_requested --> canceled: Worker stops at batch boundary
  failed --> queued: Resume API/CLI (same mapping_hash)
  canceled --> queued: Resume API/CLI (same mapping_hash)
```

## Recovery Procedures

1. **Worker Crash / Lease Expiry**: If a worker dies mid-job, its `lease_expires_at` expires (default 30s). Another worker (or restarted worker) reclaims the job via `claimNextJob`, increments `attempt_count`, and resumes from `ops.checkpoints.last_committed_key`.
2. **Failed Job Resume**: Inspect `GET /api/v1/jobs/:id/report` and `GET /api/v1/jobs/:id/rejects`. Once root cause is resolved, call `POST /api/v1/jobs/:id/resume` (or `npm run cli -- resume -j <jobId>`). Mapping hash changes are rejected on resume.
3. **Cancelation**: `POST /api/v1/jobs/:id/cancel` stops the worker at the next batch boundary. Previously committed batches remain committed in PostgreSQL (per-batch atomic semantics).
