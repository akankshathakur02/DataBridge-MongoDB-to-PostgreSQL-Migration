import type { JobMode, JobStatus, ValidationMode } from '../schemas/job.js';
import type { MigrationMapping } from '../schemas/mapping.js';

export interface ApiErrorEnvelope {
  error: {
    code: string;
    message: string;
    details?: unknown;
    requestId?: string;
  };
}

export interface MigrationJobRecord {
  id: string;
  idempotency_key: string;
  mapping_id: string;
  mapping_version: string;
  mapping_hash: string;
  mapping_snapshot: MigrationMapping;
  mode: JobMode;
  validation_mode: ValidationMode;
  batch_size: number;
  status: JobStatus;
  source_db: string;
  total_source_docs: number | null;
  docs_scanned: number;
  docs_inserted: number;
  docs_updated: number;
  docs_unchanged: number;
  docs_rejected: number;
  worker_id: string | null;
  owner_token: string | null;
  lease_expires_at: string | null;
  heartbeat_at: string | null;
  attempt_count: number;
  error_message: string | null;
  created_at: string;
  started_at: string | null;
  finished_at: string | null;
}

export interface JobStepRecord {
  id: string;
  job_id: string;
  collection_name: string;
  target_table: string;
  step_order: number;
  status: string;
  source_count: number | null;
  docs_scanned: number;
  docs_inserted: number;
  docs_updated: number;
  docs_unchanged: number;
  docs_rejected: number;
  started_at: string | null;
  finished_at: string | null;
  error_message: string | null;
}

export interface BatchResultRecord {
  id: string;
  job_id: string;
  collection_name: string;
  batch_index: number;
  start_key: string | null;
  end_key: string | null;
  docs_scanned: number;
  docs_inserted: number;
  docs_updated: number;
  docs_unchanged: number;
  docs_rejected: number;
  duration_ms: number;
  status: 'committed' | 'rolled_back' | 'failed';
  error_message: string | null;
  created_at: string;
}

export interface RejectedRecord {
  id: string;
  job_id: string;
  collection_name: string;
  source_id: string;
  reason_code: string;
  reason_message: string;
  field_name: string | null;
  created_at: string;
}

export interface ReconciliationResultRecord {
  id: string;
  job_id: string;
  collection_name: string;
  target_table: string;
  status: 'passed' | 'failed';
  source_scanned: number;
  source_eligible: number;
  target_mapped_count: number;
  docs_inserted: number;
  docs_updated: number;
  docs_unchanged: number;
  docs_rejected: number;
  source_sum_check: Record<string, string>;
  target_sum_check: Record<string, string>;
  orphan_fk_count: number;
  duplicate_source_id_count: number;
  join_pair_source_count: number;
  join_pair_target_count: number;
  checksum_source: string | null;
  checksum_target: string | null;
  mismatches: Array<{
    type: string;
    sourceId?: string;
    detail: string;
  }>;
  created_at: string;
}

export interface DryRunCollectionPreview {
  collection: string;
  targetTable: string;
  dependencyOrder: number;
  sourceCount: number;
  sampledCount: number;
  validSampleCount: number;
  rejectedSampleCount: number;
  sampleErrors: Array<{ sourceId: string; reason: string }>;
  ddlPreview: string;
}

export interface DryRunResult {
  mappingId: string;
  mappingHash: string;
  executionOrder: string[];
  isValid: boolean;
  collections: DryRunCollectionPreview[];
  warnings: string[];
}
