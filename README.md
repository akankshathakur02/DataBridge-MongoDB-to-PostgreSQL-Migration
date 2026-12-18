# DataBridge — Automated MongoDB to PostgreSQL Migration Platform

DataBridge is a production-structured, local-first MongoDB-to-PostgreSQL ETL and reconciliation platform built upon and extending the MIT-licensed [`mongo-to-postgres`](https://github.com/alxnkt/mongo-to-postgres) (v0.0.5) reference. See [`ATTRIBUTION.md`](./ATTRIBUTION.md) and [`docs/REFERENCE_AUDIT.md`](./docs/REFERENCE_AUDIT.md) for the full upstream audit and attribution.

## Features

- **Streaming Cursor Extraction**: Native MongoDB driver cursors with explicit projection, configurable `batchSize` (100–5000), and `_id` seek pagination.
- **Declarative Mapping & Topological Sort**: Zod-validated JSON mappings ([`configs/sample-mapping.json`](./configs/sample-mapping.json)) with identifier allowlisting, cycle detection, automatic FK dependency ordering, and dry-run DDL/sample previews.
- **Lossless BSON-to-PostgreSQL**: Preserves `ObjectId`, `Decimal128` -> `NUMERIC`, `Date` -> `TIMESTAMPTZ`, nested object flattening, `JSONB` arrays, and deduplicated many-to-many join tables (`demo.employee_awards`).
- **Transactional Checkpointing & Durable Queue**: PostgreSQL `ops.migration_jobs` queue (`FOR UPDATE SKIP LOCKED`, `owner_token` fencing, lease/heartbeat) with per-batch `BEGIN/COMMIT` transactions across target rows, `ops.id_map`, `ops.checkpoints`, and `ops.rejected_records`.
- **Automated Reconciliation**: Verifies `scanned = inserted + updated + unchanged + rejected`, scoped target counts, exact fixed-point `BigInt` decimal sums, orphan FK checks, join-pair counts, and canonical row SHA-256 checksums.
- **REST API, CLI & React Console**: Shared `MigrationService` powering Express REST endpoints, a Commander CLI, and a React/Vite/TypeScript dashboard.

## Architecture & Docs

- [Reference Repository Audit](./docs/REFERENCE_AUDIT.md)
- [System Architecture](./docs/architecture.md)
- [PostgreSQL ERD](./docs/erd.md)
- [Operations Runbook](./docs/runbook.md)

## Quick Start (Docker Compose)

### 1. Configure Environment

**Windows PowerShell:**
```powershell
Copy-Item .env.example .env
```

**Linux / macOS:**
```bash
cp .env.example .env
```

### 2. Start Services & Apply Migrations

```bash
docker compose up -d --build
```

### 3. Seed Demo Dataset (1,000 Employees)

```bash
npm install
npm run seed -- --count 1000
```

### 4. Run a Migration via CLI or Dashboard

- **Dashboard**: Open `http://localhost:5173`, select `Organization Demo (Departments, Awards, Employees)`, run **Dry-Run & Preview**, and click **Start Migration**.
- **CLI**:
```bash
npm run cli -- dry-run -m org_demo_v1
npm run cli -- migrate -m org_demo_v1 -b 500
```

## Local Development & Testing

```bash
npm install
npm run lint
npm run typecheck
npm run build
npm run test:unit
```

For integration tests (requires running MongoDB 7+ and PostgreSQL 16+):
```bash
npm run migrate:up
npm run test:integration
```

## API Examples

```bash
# Readiness probe
curl http://localhost:4000/health/ready

# Dry-run plan
curl -X POST http://localhost:4000/api/v1/plans/dry-run \
  -H "Content-Type: application/json" \
  -d '{"mappingId":"org_demo_v1","sampleSize":10,"validationMode":"lenient"}'

# Enqueue migration job
curl -X POST http://localhost:4000/api/v1/jobs \
  -H "Content-Type: application/json" \
  -H "Authorization: Bearer dev-operator-token-change-me" \
  -H "Idempotency-Key: demo-run-001" \
  -d '{"mappingId":"org_demo_v1","batchSize":500,"validationMode":"lenient"}'
```

## Known Limitations

- **Per-batch atomicity**: Each batch commits atomically; canceling or failing mid-job leaves earlier committed batches in PostgreSQL and resumes from the last committed checkpoint.
- **Snapshot consistency**: Uses a captured `_id` upper bound per collection; concurrent multi-collection writes in MongoDB during extraction would require a MongoDB replica-set snapshot read concern.
- **No CDC**: Supports full idempotent upserts and checkpoint resume; real-time change data capture (oplog/change streams) is not implemented.
