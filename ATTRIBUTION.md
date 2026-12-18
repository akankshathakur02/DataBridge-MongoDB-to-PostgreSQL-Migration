# Attribution & Licensing

## Upstream Reference

DataBridge is built upon and extends the permissively licensed open-source project:

- **Project**: `mongo-to-postgres` (v0.0.5)
- **Upstream URL**: https://github.com/alxnkt/mongo-to-postgres
- **Author**: `alxnkt <alxnkt@mail.ru>`
- **License**: MIT License — `Copyright (c) 2020 alxnkt`

The original MIT License text and copyright notice are preserved verbatim in [`LICENSE`](./LICENSE), and the unmodified upstream v0.0.5 source files are archived in [`reference/mongo-to-postgres-v0.0.5/`](./reference/mongo-to-postgres-v0.0.5/).

## Summary of Original Contributions (DataBridge)

While `mongo-to-postgres` v0.0.5 provided a minimal ~165-line single-process script demonstrating sequential MongoDB-to-PostgreSQL table copying, DataBridge re-architects and extends the platform with original engineering contributions:

- **TypeScript Strict Monorepo**: Restructured into npm workspaces (`packages/shared`, `packages/migration-core`, `apps/api`, `apps/worker`, `apps/cli`, `apps/web`).
- **Streaming & Cursor Extraction**: Replaced full-collection `Model.find({})` RAM loads with native MongoDB driver cursors, configurable `batchSize`, explicit projection, and `_id` seek/range pagination.
- **Declarative Mapping & Dependency Graph**: Added Zod-validated JSON mapping contracts, identifier allowlisting, automatic topological sorting of foreign-key dependencies, cycle detection, and dry-run validation.
- **Lossless BSON-to-SQL Transformation**: Replaced `JSON.parse(JSON.stringify(...))` and `delete row._id` mutation with pure transformation functions supporting `ObjectId`, `Decimal128` -> `NUMERIC`, `Date` -> `TIMESTAMPTZ`, nested field flattening, and explicit join-table/JSONB array policies.
- **Durable Batch Transactions & Checkpointing**: Replaced row-by-row inserts and in-memory `idsMap` arrays with PostgreSQL per-batch transactions, parameterized multi-row upserts (`ON CONFLICT`), persistent `ops.id_map`, and `ops.checkpoints`.
- **PostgreSQL-Backed Job Queue**: Implemented a durable `ops.jobs` queue using `FOR UPDATE SKIP LOCKED`, worker lease/heartbeat, fencing tokens, bounded retries, and graceful `SIGTERM` handling.
- **Reconciliation & Quarantine**: Added post-load reconciliation (scanned vs. inserted/updated/unchanged/rejected counts, exact `Decimal` sums, referential integrity, and canonical row checksums) plus `ops.rejected_records` quarantine.
- **REST API, CLI & React Dashboard**: Built an Express REST API with OpenAPI spec, operator token auth, rate limiting, a shared-core CLI, and a React/Vite/TypeScript admin dashboard.
- **Containerization, CI & Testing**: Added Docker Compose, PostgreSQL SQL migrations, deterministic fixture seeding, Vitest unit/integration tests, and GitHub Actions CI.
