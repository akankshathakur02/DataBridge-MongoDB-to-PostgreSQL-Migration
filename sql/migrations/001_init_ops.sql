-- 001_init_ops.sql: DataBridge Operational Metadata & Durable Job Queue Schema

CREATE EXTENSION IF NOT EXISTS pgcrypto;

CREATE SCHEMA IF NOT EXISTS ops;

CREATE TABLE IF NOT EXISTS ops.schema_migrations (
  version TEXT PRIMARY KEY,
  applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS ops.migration_jobs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  idempotency_key TEXT NOT NULL UNIQUE,
  mapping_id TEXT NOT NULL,
  mapping_version TEXT NOT NULL,
  mapping_hash TEXT NOT NULL,
  mapping_snapshot JSONB NOT NULL,
  mode TEXT NOT NULL CHECK (mode IN ('full', 'resume', 'incremental')),
  validation_mode TEXT NOT NULL CHECK (validation_mode IN ('strict', 'lenient')),
  batch_size INTEGER NOT NULL CHECK (batch_size BETWEEN 100 AND 5000),
  status TEXT NOT NULL CHECK (status IN (
    'queued',
    'running',
    'completed',
    'completed_with_rejections',
    'failed',
    'cancel_requested',
    'canceled'
  )),
  source_db TEXT NOT NULL,
  total_source_docs BIGINT,
  docs_scanned BIGINT NOT NULL DEFAULT 0,
  docs_inserted BIGINT NOT NULL DEFAULT 0,
  docs_updated BIGINT NOT NULL DEFAULT 0,
  docs_unchanged BIGINT NOT NULL DEFAULT 0,
  docs_rejected BIGINT NOT NULL DEFAULT 0,
  worker_id TEXT,
  owner_token UUID,
  lease_expires_at TIMESTAMPTZ,
  heartbeat_at TIMESTAMPTZ,
  attempt_count INTEGER NOT NULL DEFAULT 0,
  error_message TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  started_at TIMESTAMPTZ,
  finished_at TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS idx_ops_jobs_status_created
  ON ops.migration_jobs (status, created_at ASC);

CREATE INDEX IF NOT EXISTS idx_ops_jobs_mapping_status
  ON ops.migration_jobs (mapping_id, status);

CREATE TABLE IF NOT EXISTS ops.job_steps (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  job_id UUID NOT NULL REFERENCES ops.migration_jobs(id) ON DELETE CASCADE,
  collection_name TEXT NOT NULL,
  target_table TEXT NOT NULL,
  step_order INTEGER NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('pending', 'running', 'completed', 'failed', 'canceled')),
  source_count BIGINT,
  docs_scanned BIGINT NOT NULL DEFAULT 0,
  docs_inserted BIGINT NOT NULL DEFAULT 0,
  docs_updated BIGINT NOT NULL DEFAULT 0,
  docs_unchanged BIGINT NOT NULL DEFAULT 0,
  docs_rejected BIGINT NOT NULL DEFAULT 0,
  started_at TIMESTAMPTZ,
  finished_at TIMESTAMPTZ,
  error_message TEXT,
  UNIQUE (job_id, collection_name)
);

CREATE TABLE IF NOT EXISTS ops.batch_results (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  job_id UUID NOT NULL REFERENCES ops.migration_jobs(id) ON DELETE CASCADE,
  collection_name TEXT NOT NULL,
  batch_index INTEGER NOT NULL,
  start_key TEXT,
  end_key TEXT,
  docs_scanned INTEGER NOT NULL DEFAULT 0,
  docs_inserted INTEGER NOT NULL DEFAULT 0,
  docs_updated INTEGER NOT NULL DEFAULT 0,
  docs_unchanged INTEGER NOT NULL DEFAULT 0,
  docs_rejected INTEGER NOT NULL DEFAULT 0,
  duration_ms INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL CHECK (status IN ('committed', 'rolled_back', 'failed')),
  error_message TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_ops_batch_results_job_col
  ON ops.batch_results (job_id, collection_name, batch_index);

CREATE TABLE IF NOT EXISTS ops.checkpoints (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  job_id UUID NOT NULL REFERENCES ops.migration_jobs(id) ON DELETE CASCADE,
  source_system TEXT NOT NULL,
  collection_name TEXT NOT NULL,
  mapping_hash TEXT NOT NULL,
  last_committed_key TEXT NOT NULL,
  last_batch_index INTEGER NOT NULL,
  upper_bound_key TEXT,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (job_id, source_system, collection_name, mapping_hash)
);

CREATE TABLE IF NOT EXISTS ops.id_map (
  id BIGSERIAL PRIMARY KEY,
  source_system TEXT NOT NULL,
  source_collection TEXT NOT NULL,
  source_id TEXT NOT NULL,
  source_id_type TEXT NOT NULL DEFAULT 'objectId',
  target_schema TEXT NOT NULL,
  target_table TEXT NOT NULL,
  target_id BIGINT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (source_system, source_collection, source_id, target_schema, target_table)
);

CREATE INDEX IF NOT EXISTS idx_ops_id_map_lookup
  ON ops.id_map (source_system, source_collection, source_id);

CREATE TABLE IF NOT EXISTS ops.rejected_records (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  job_id UUID NOT NULL REFERENCES ops.migration_jobs(id) ON DELETE CASCADE,
  collection_name TEXT NOT NULL,
  source_id TEXT NOT NULL,
  reason_code TEXT NOT NULL,
  reason_message TEXT NOT NULL,
  field_name TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_ops_rejected_job_col
  ON ops.rejected_records (job_id, collection_name, created_at DESC);

CREATE TABLE IF NOT EXISTS ops.reconciliation_results (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  job_id UUID NOT NULL REFERENCES ops.migration_jobs(id) ON DELETE CASCADE,
  collection_name TEXT NOT NULL,
  target_table TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('passed', 'failed')),
  source_scanned BIGINT NOT NULL,
  source_eligible BIGINT NOT NULL,
  target_mapped_count BIGINT NOT NULL,
  docs_inserted BIGINT NOT NULL,
  docs_updated BIGINT NOT NULL,
  docs_unchanged BIGINT NOT NULL,
  docs_rejected BIGINT NOT NULL,
  source_sum_check JSONB NOT NULL DEFAULT '{}'::jsonb,
  target_sum_check JSONB NOT NULL DEFAULT '{}'::jsonb,
  orphan_fk_count BIGINT NOT NULL DEFAULT 0,
  duplicate_source_id_count BIGINT NOT NULL DEFAULT 0,
  join_pair_source_count BIGINT NOT NULL DEFAULT 0,
  join_pair_target_count BIGINT NOT NULL DEFAULT 0,
  checksum_source TEXT,
  checksum_target TEXT,
  mismatches JSONB NOT NULL DEFAULT '[]'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (job_id, collection_name)
);
