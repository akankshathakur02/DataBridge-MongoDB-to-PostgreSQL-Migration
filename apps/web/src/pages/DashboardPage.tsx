import React, { useCallback, useEffect, useState } from 'react';
import {
  Activity,
  CheckCircle2,
  Database,
  Download,
  Play,
  RefreshCw,
  RotateCcw,
  ShieldCheck,
  XCircle
} from 'lucide-react';
import {
  apiClient,
  type DryRunResponse,
  type JobReportResponse,
  type MappingSummary,
  type MigrationJob
} from '../api/client.ts';
import { StatusBadge } from '../components/StatusBadge.tsx';

export const DashboardPage: React.FC = () => {
  const [health, setHealth] = useState<'ready' | 'not_ready' | 'checking'>('checking');
  const [mappings, setMappings] = useState<MappingSummary[]>([]);
  const [selectedMappingId, setSelectedMappingId] = useState<string>('');
  const [batchSize, setBatchSize] = useState<number>(500);
  const [validationMode, setValidationMode] = useState<'lenient' | 'strict'>('lenient');
  const [dryRunResult, setDryRunResult] = useState<DryRunResponse | null>(null);
  const [dryRunLoading, setDryRunLoading] = useState(false);

  const [jobs, setJobs] = useState<MigrationJob[]>([]);
  const [selectedJobId, setSelectedJobId] = useState<string | null>(null);
  const [report, setReport] = useState<JobReportResponse | null>(null);
  const [batches, setBatches] = useState<
    Array<{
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
    }>
  >([]);
  const [activeTab, setActiveTab] = useState<'steps' | 'reconciliation' | 'batches' | 'rejects'>('steps');
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const refreshData = useCallback(async () => {
    try {
      const [hRes, mRes, jRes] = await Promise.all([
        apiClient.getReady().catch(() => ({ status: 'not_ready' })),
        apiClient.listMappings(),
        apiClient.listJobs()
      ]);
      setHealth(hRes.status === 'ready' ? 'ready' : 'not_ready');
      setMappings(mRes.items);
      if (!selectedMappingId && mRes.items[0]) {
        setSelectedMappingId(mRes.items[0].id);
      }
      setJobs(jRes.items);
      if (!selectedJobId && jRes.items[0]) {
        setSelectedJobId(jRes.items[0].id);
      }
      setErrorMsg(null);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to load dashboard data');
    }
  }, [selectedJobId, selectedMappingId]);

  useEffect(() => {
    void refreshData();
    const timer = setInterval(() => {
      void refreshData();
    }, 3000);
    return () => clearInterval(timer);
  }, [refreshData]);

  useEffect(() => {
    if (!selectedJobId) return;
    let active = true;
    const loadDetails = async () => {
      try {
        const [rep, bat] = await Promise.all([
          apiClient.getJobReport(selectedJobId),
          apiClient.getJobBatches(selectedJobId)
        ]);
        if (active) {
          setReport(rep);
          setBatches(bat.items);
        }
      } catch {
        // handled by main error banner if needed
      }
    };
    void loadDetails();
    const timer = setInterval(() => void loadDetails(), 2500);
    return () => {
      active = false;
      clearInterval(timer);
    };
  }, [selectedJobId]);

  const handleDryRun = async () => {
    if (!selectedMappingId) return;
    setDryRunLoading(true);
    setErrorMsg(null);
    try {
      const res = await apiClient.dryRun(selectedMappingId, validationMode);
      setDryRunResult(res);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Dry-run failed');
    } finally {
      setDryRunLoading(false);
    }
  };

  const handleCreateJob = async () => {
    if (!selectedMappingId) return;
    setSubmitting(true);
    setErrorMsg(null);
    try {
      const { job } = await apiClient.createJob({
        mappingId: selectedMappingId,
        batchSize,
        validationMode
      });
      setSelectedJobId(job.id);
      await refreshData();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to start migration job');
    } finally {
      setSubmitting(false);
    }
  };

  const handleCancel = async (jobId: string) => {
    try {
      await apiClient.cancelJob(jobId);
      await refreshData();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Cancel failed');
    }
  };

  const handleResume = async (jobId: string) => {
    try {
      await apiClient.resumeJob(jobId);
      await refreshData();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Resume failed');
    }
  };

  const handleExportReport = () => {
    if (!report) return;
    const blob = new Blob([JSON.stringify(report, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `databridge-report-${report.job.id}.json`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const totalScanned = jobs.reduce((acc, j) => acc + Number(j.docs_scanned), 0);
  const totalCommitted = jobs.reduce((acc, j) => acc + Number(j.docs_inserted) + Number(j.docs_updated), 0);
  const totalRejected = jobs.reduce((acc, j) => acc + Number(j.docs_rejected), 0);
  const successCount = jobs.filter((j) => j.status === 'completed' || j.status === 'completed_with_rejections').length;

  return (
    <div className="container">
      <header className="header">
        <div className="brand">
          <Database size={28} color="#10b981" />
          <div>
            <h1 className="brand-title">DataBridge Migration Console</h1>
            <p className="brand-sub">MongoDB to PostgreSQL Durable ETL & Reconciliation</p>
          </div>
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
          <StatusBadge status={health === 'ready' ? 'passed' : health === 'not_ready' ? 'failed' : 'queued'} />
          <button className="btn" onClick={() => void refreshData()}>
            <RefreshCw size={14} /> Refresh
          </button>
        </div>
      </header>

      {errorMsg && <div className="alert-err">{errorMsg}</div>}

      <section className="grid-4">
        <div className="card">
          <div className="stat-label">Total Jobs</div>
          <div className="stat-value">{jobs.length}</div>
        </div>
        <div className="card">
          <div className="stat-label">Docs Scanned</div>
          <div className="stat-value">{totalScanned.toLocaleString()}</div>
        </div>
        <div className="card">
          <div className="stat-label">Committed / Rejected</div>
          <div className="stat-value">
            {totalCommitted.toLocaleString()} <span style={{ fontSize: '0.95rem', color: '#fcd34d' }}>/ {totalRejected}</span>
          </div>
        </div>
        <div className="card">
          <div className="stat-label">Successful Runs</div>
          <div className="stat-value">{successCount}</div>
        </div>
      </section>

      <section className="grid-2">
        <div className="card">
          <h2 className="card-title">
            <span><ShieldCheck size={16} style={{ verticalAlign: 'text-bottom', marginRight: 6 }} />Migration Wizard</span>
          </h2>
          <div className="form-row">
            <label className="form-label" htmlFor="mapping-select">Approved Mapping</label>
            <select
              id="mapping-select"
              className="select"
              value={selectedMappingId}
              onChange={(e) => {
                setSelectedMappingId(e.target.value);
                setDryRunResult(null);
              }}
            >
              {mappings.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.name} (v{m.version})
                </option>
              ))}
            </select>
          </div>

          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
            <div className="form-row">
              <label className="form-label" htmlFor="batch-size">Batch Size (100–5000)</label>
              <input
                id="batch-size"
                type="number"
                min={100}
                max={5000}
                step={100}
                className="input"
                value={batchSize}
                onChange={(e) => setBatchSize(Number(e.target.value))}
              />
            </div>
            <div className="form-row">
              <label className="form-label" htmlFor="val-mode">Validation Mode</label>
              <select
                id="val-mode"
                className="select"
                value={validationMode}
                onChange={(e) => setValidationMode(e.target.value as 'lenient' | 'strict')}
              >
                <option value="lenient">Lenient (Quarantine Rejects)</option>
                <option value="strict">Strict (Fail on Reject)</option>
              </select>
            </div>
          </div>

          <div style={{ display: 'flex', gap: 10, marginTop: 6 }}>
            <button className="btn" onClick={() => void handleDryRun()} disabled={dryRunLoading || !selectedMappingId}>
              {dryRunLoading ? 'Validating...' : 'Dry-Run & Preview'}
            </button>
            <button className="btn btn-primary" onClick={() => void handleCreateJob()} disabled={submitting || !selectedMappingId}>
              <Play size={14} /> {submitting ? 'Submitting...' : 'Start Migration'}
            </button>
          </div>

          {dryRunResult && (
            <div style={{ marginTop: 16, paddingTop: 14, borderTop: '1px solid var(--border)' }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 8 }}>
                <span className="stat-label">Topological Order</span>
                <span className="mono">{dryRunResult.executionOrder.join(' -> ')}</span>
              </div>
              {dryRunResult.collections.map((c) => (
                <div key={c.collection} style={{ fontSize: '0.82rem', padding: '6px 0', borderBottom: '1px solid #1e293b' }}>
                  <strong>{c.collection}</strong> &rarr; <span className="mono">{c.targetTable}</span> ({c.sourceCount} docs, sample valid {c.validSampleCount}/{c.sampledCount})
                </div>
              ))}
            </div>
          )}
        </div>

        <div className="card">
          <h2 className="card-title">
            <span><Activity size={16} style={{ verticalAlign: 'text-bottom', marginRight: 6 }} />Recent Migration Jobs</span>
          </h2>
          {jobs.length === 0 ? (
            <p style={{ color: 'var(--muted)', fontSize: '0.875rem' }}>No migration jobs yet. Run a dry-run or start a migration.</p>
          ) : (
            <div className="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>Job</th>
                    <th>Status</th>
                    <th>Progress</th>
                    <th>Scanned / Rejects</th>
                    <th>Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {jobs.map((job) => {
                    const total = job.total_source_docs;
                    const pct = total && total > 0 ? Math.min(100, Math.round((Number(job.docs_scanned) / total) * 100)) : null;
                    return (
                      <tr
                        key={job.id}
                        className={`clickable ${selectedJobId === job.id ? 'selected' : ''}`}
                        onClick={() => setSelectedJobId(job.id)}
                      >
                        <td className="mono">{job.id.slice(0, 8)}...</td>
                        <td><StatusBadge status={job.status} /></td>
                        <td style={{ minWidth: 110 }}>
                          {pct !== null ? (
                            <>
                              <span style={{ fontSize: '0.78rem' }}>{pct}%</span>
                              <div className="progress-track">
                                <div className="progress-fill" style={{ width: `${pct}%` }} />
                              </div>
                            </>
                          ) : (
                            <span style={{ color: 'var(--muted)', fontSize: '0.78rem' }}>Counting...</span>
                          )}
                        </td>
                        <td>
                          {Number(job.docs_scanned).toLocaleString()} / <span style={{ color: '#fcd34d' }}>{job.docs_rejected}</span>
                        </td>
                        <td onClick={(e) => e.stopPropagation()}>
                          {(job.status === 'queued' || job.status === 'running') && (
                            <button className="btn btn-danger" onClick={() => void handleCancel(job.id)}>
                              <XCircle size={13} /> Cancel
                            </button>
                          )}
                          {(job.status === 'failed' || job.status === 'canceled') && (
                            <button className="btn" onClick={() => void handleResume(job.id)}>
                              <RotateCcw size={13} /> Resume
                            </button>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </section>

      {report && (
        <section className="card">
          <div className="card-title">
            <span>
              Job Detail: <span className="mono">{report.job.id}</span> <StatusBadge status={report.job.status} />
            </span>
            <div style={{ display: 'flex', gap: 10, alignItems: 'center' }}>
              {report.job.throughputDocsPerSec !== null && (
                <span className="mono" style={{ color: 'var(--accent)' }}>
                  {report.job.throughputDocsPerSec} docs/s
                </span>
              )}
              <button className="btn" onClick={handleExportReport}>
                <Download size={14} /> Export JSON
              </button>
            </div>
          </div>

          {report.job.errorMessage && (
            <div className="alert-err">{report.job.errorMessage}</div>
          )}

          <div className="tabs">
            <button className={`tab ${activeTab === 'steps' ? 'active' : ''}`} onClick={() => setActiveTab('steps')}>
              Steps ({report.steps.length})
            </button>
            <button className={`tab ${activeTab === 'reconciliation' ? 'active' : ''}`} onClick={() => setActiveTab('reconciliation')}>
              Reconciliation ({report.reconciliation.length})
            </button>
            <button className={`tab ${activeTab === 'batches' ? 'active' : ''}`} onClick={() => setActiveTab('batches')}>
              Batches ({batches.length})
            </button>
            <button className={`tab ${activeTab === 'rejects' ? 'active' : ''}`} onClick={() => setActiveTab('rejects')}>
              Rejected Records ({report.sampleRejects.length})
            </button>
          </div>

          {activeTab === 'steps' && (
            <div className="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>Order</th>
                    <th>Collection</th>
                    <th>Target</th>
                    <th>Status</th>
                    <th>Inserted</th>
                    <th>Updated</th>
                    <th>Unchanged</th>
                    <th>Rejected</th>
                  </tr>
                </thead>
                <tbody>
                  {report.steps.map((s) => (
                    <tr key={s.id}>
                      <td>{s.step_order}</td>
                      <td>{s.collection_name}</td>
                      <td className="mono">{s.target_table}</td>
                      <td><StatusBadge status={s.status} /></td>
                      <td>{s.docs_inserted}</td>
                      <td>{s.docs_updated}</td>
                      <td>{s.docs_unchanged}</td>
                      <td>{s.docs_rejected}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          {activeTab === 'reconciliation' && (
            <div className="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>Collection</th>
                    <th>Status</th>
                    <th>Eligible / Target</th>
                    <th>Orphan FKs</th>
                    <th>Join Pairs (Src/Tgt)</th>
                    <th>Sum Checks</th>
                  </tr>
                </thead>
                <tbody>
                  {report.reconciliation.map((r) => (
                    <tr key={r.id}>
                      <td>{r.collection_name}</td>
                      <td>
                        <StatusBadge status={r.status} />
                        {r.status === 'passed' && <CheckCircle2 size={14} color="#10b981" style={{ marginLeft: 6, verticalAlign: 'middle' }} />}
                      </td>
                      <td>{r.source_eligible} / {r.target_mapped_count}</td>
                      <td>{r.orphan_fk_count}</td>
                      <td>{r.join_pair_source_count} / {r.join_pair_target_count}</td>
                      <td className="mono">
                        {Object.keys(r.source_sum_check).map((k) => (
                          <div key={k}>{k}: {r.source_sum_check[k]} == {r.target_sum_check[k]}</div>
                        ))}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          {activeTab === 'batches' && (
            <div className="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>Collection</th>
                    <th>Batch #</th>
                    <th>Status</th>
                    <th>Scanned</th>
                    <th>Inserted</th>
                    <th>Updated</th>
                    <th>Unchanged</th>
                    <th>Rejected</th>
                    <th>Duration</th>
                  </tr>
                </thead>
                <tbody>
                  {batches.map((b) => (
                    <tr key={b.id}>
                      <td>{b.collection_name}</td>
                      <td>{b.batch_index}</td>
                      <td><StatusBadge status={b.status === 'committed' ? 'completed' : 'failed'} /></td>
                      <td>{b.docs_scanned}</td>
                      <td>{b.docs_inserted}</td>
                      <td>{b.docs_updated}</td>
                      <td>{b.docs_unchanged}</td>
                      <td>{b.docs_rejected}</td>
                      <td>{b.duration_ms} ms</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          {activeTab === 'rejects' && (
            <div className="table-wrap">
              {report.sampleRejects.length === 0 ? (
                <p style={{ color: 'var(--muted)', fontSize: '0.85rem' }}>No rejected records for this job.</p>
              ) : (
                <table>
                  <thead>
                    <tr>
                      <th>Collection</th>
                      <th>Source ID</th>
                      <th>Reason Code</th>
                      <th>Field</th>
                      <th>Message</th>
                    </tr>
                  </thead>
                  <tbody>
                    {report.sampleRejects.map((rej) => (
                      <tr key={rej.id}>
                        <td>{rej.collection_name}</td>
                        <td className="mono">{rej.source_id}</td>
                        <td className="mono">{rej.reason_code}</td>
                        <td className="mono">{rej.field_name ?? '-'}</td>
                        <td>{rej.reason_message}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </div>
          )}
        </section>
      )}
    </div>
  );
};
