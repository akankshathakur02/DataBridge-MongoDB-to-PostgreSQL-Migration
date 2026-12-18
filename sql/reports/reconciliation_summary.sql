-- Reconciliation summary report query for a given job_id
SELECT
  j.id AS job_id,
  j.mapping_id,
  j.status AS job_status,
  r.collection_name,
  r.target_table,
  r.status AS recon_status,
  r.source_scanned,
  r.source_eligible,
  r.target_mapped_count,
  r.docs_inserted,
  r.docs_updated,
  r.docs_unchanged,
  r.docs_rejected,
  r.orphan_fk_count,
  r.duplicate_source_id_count,
  r.join_pair_source_count,
  r.join_pair_target_count
FROM ops.migration_jobs j
JOIN ops.reconciliation_results r ON r.job_id = j.id
ORDER BY j.created_at DESC, r.collection_name;
