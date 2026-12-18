# DataBridge Architecture

## System Overview

DataBridge decouples control-plane job submission (Express REST API + React Dashboard) from data-plane execution (PostgreSQL-backed worker queue + streaming MongoDB-to-PostgreSQL ETL engine).

```mermaid
flowchart LR
  UI["React Dashboard (Vite)"] -->|REST + Operator Token| API["Express REST API"]
  CLI["DataBridge CLI"] -->|Shared MigrationService| PG_OPS
  API -->|Enqueue / Status / Cancel / Resume| PG_OPS[("PostgreSQL ops.* Queue")]
  PG_OPS -->|FOR UPDATE SKIP LOCKED + Lease| WRK["Worker Process"]
  WRK -->|Sorted _id Seek Cursor| MONGO[("MongoDB Source")]
  WRK -->|Transform + Validate| CORE["migration-core"]
  CORE -->|Batch TX + ON CONFLICT + id_map + Checkpoint| PG_DEMO[("PostgreSQL demo.* Target")]
  CORE -->|Quarantine Rejects| PG_OPS
  WRK -->|Counts, Sums, FKs, Checksums| RECON["Reconciliation Engine"]
  RECON --> PG_OPS
```

## Key Design Decisions

1. **PostgreSQL-Backed Durable Queue**: Uses `ops.migration_jobs` with `FOR UPDATE SKIP LOCKED`, `owner_token` fencing, and lease/heartbeat (`lease_expires_at`, `heartbeat_at`). No external Redis required.
2. **Per-Batch Transaction Atomicity**: Each batch executes inside `BEGIN ... COMMIT` writing target rows, `ops.id_map`, `ops.rejected_records`, `ops.checkpoints`, and `ops.batch_results` together. On failure, the entire batch rolls back and the checkpoint is not advanced.
3. **Bounded Memory**: Source extraction uses native MongoDB cursors with explicit projection and `_id` seek pagination; FK resolution uses bulk `ANY($1::text[])` queries against `ops.id_map`.
4. **Strict Identifier & Mapping Allowlisting**: All mappings are validated by Zod (`@databridge/shared`) against allowlisted schemas, tables, and safe identifier regexes before execution.
