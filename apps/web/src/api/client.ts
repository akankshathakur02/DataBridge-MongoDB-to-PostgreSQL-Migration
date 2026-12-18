const API_BASE = import.meta.env.VITE_API_BASE_URL || 'http://localhost:4000';
const OPERATOR_TOKEN = import.meta.env.VITE_OPERATOR_TOKEN || 'dev-operator-token-change-me';

async function apiFetch<T>(path: string, init: RequestInit = {}): Promise<T> {
  const headers = new Headers(init.headers);
  if (!headers.has('Content-Type') && init.body) {
    headers.set('Content-Type', 'application/json');
  }
  const res = await fetch(`${API_BASE}${path}`, { ...init, headers });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const msg = data?.error?.message || `Request failed with status ${res.status}`;
    throw new Error(msg);
  }
  return data as T;
}

export interface MappingSummary {
  id: string;
  name: string;
  version: string;
  description: string;
  mappingHash: string;
  executionOrder: string[];
  collectionCount: number;
}

export interface DryRunResponse {
  mappingId: string;
  mappingHash: string;
  executionOrder: string[];
  isValid: boolean;
  warnings: string[];
  collections: Array<{
    collection: string;
    targetTable: string;
    dependencyOrder: number;
    sourceCount: number;
    sampledCount: number;
    validSampleCount: number;
    rejectedSampleCount: number;
    sampleErrors: Array<{ sourceId: string; reason: string }>;
    ddlPreview: string;
  }>;
}

export interface MigrationJob {
  id: string;
  mapping_id: string;
  mapping_version: string;
  mode: string;
  validation_mode: string;
  batch_size: number;
  status: string;
  total_source_docs: number | null;
  docs_scanned: number;
  docs_inserted: number;
  docs_updated: number;
  docs_unchanged: number;
  docs_rejected: number;
  error_message: string | null;
  created_at: string;
  started_at: string | null;
  finished_at: string | null;
}

export interface JobReportResponse {
  job: {
    id: string;
    mappingId: string;
    status: string;
    docsScanned: number;
    docsInserted: number;
    docsUpdated: number;
    docsUnchanged: number;
    docsRejected: number;
    durationMs: number | null;
    throughputDocsPerSec: number | null;
    errorMessage: string | null;
  };
  steps: Array<{
    id: string;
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
  }>;
  reconciliation: Array<{
    id: string;
    collection_name: string;
    target_table: string;
    status: 'passed' | 'failed';
    source_scanned: number;
    source_eligible: number;
    target_mapped_count: number;
    source_sum_check: Record<string, string>;
    target_sum_check: Record<string, string>;
    orphan_fk_count: number;
    duplicate_source_id_count: number;
    join_pair_source_count: number;
    join_pair_target_count: number;
    mismatches: Array<{ type: string; detail: string }>;
  }>;
  sampleRejects: Array<{
    id: string;
    collection_name: string;
    source_id: string;
    reason_code: string;
    reason_message: string;
    field_name: string | null;
  }>;
}

export const apiClient = {
  getReady: () => apiFetch<{ status: string; postgres: string; mongodb: string }>('/health/ready'),
  listMappings: () => apiFetch<{ items: MappingSummary[] }>('/api/v1/mappings'),
  dryRun: (mappingId: string, validationMode: 'strict' | 'lenient') =>
    apiFetch<DryRunResponse>('/api/v1/plans/dry-run', {
      method: 'POST',
      body: JSON.stringify({ mappingId, sampleSize: 10, validationMode })
    }),
  listJobs: () => apiFetch<{ items: MigrationJob[]; total: number }>('/api/v1/jobs?limit=25'),
  createJob: (payload: { mappingId: string; batchSize: number; validationMode: 'strict' | 'lenient' }) =>
    apiFetch<{ job: MigrationJob }>('/api/v1/jobs', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${OPERATOR_TOKEN}`,
        'Idempotency-Key': crypto.randomUUID()
      },
      body: JSON.stringify({ ...payload, mode: 'full' })
    }),
  getJobReport: (jobId: string) => apiFetch<JobReportResponse>(`/api/v1/jobs/${jobId}/report`),
  getJobBatches: (jobId: string) =>
    apiFetch<{
      items: Array<{
        id: string;
        collection_name: string;
        batch_index: number;
        docs_scanned: number;
        docs_inserted: number;
        docs_updated: number;
        docs_unchanged: number;
        docs_rejected: number;
        duration_ms: number;
        status: string;
      }>;
    }>(`/api/v1/jobs/${jobId}/batches`),
  cancelJob: (jobId: string) =>
    apiFetch<{ job: MigrationJob }>(`/api/v1/jobs/${jobId}/cancel`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${OPERATOR_TOKEN}` }
    }),
  resumeJob: (jobId: string) =>
    apiFetch<{ job: MigrationJob }>(`/api/v1/jobs/${jobId}/resume`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${OPERATOR_TOKEN}` }
    })
};
