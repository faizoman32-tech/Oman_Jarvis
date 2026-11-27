import { useCallback, useEffect, useRef, useState } from 'react';
import { Archive, ArchiveRestore, Edit3, History, Save, Search, Trash2, Upload, X } from 'lucide-react';
import { customFetch } from '../../../../lib/api-client-react/src/custom-fetch';
import { useTwoStepConfirm } from '@/lib/two-step-confirm';

export type RecordSection = 'tasks' | 'companies' | 'employees' | 'applications' | 'documents';

type RecordView = {
  id: string;
  kind: 'company' | 'employee' | 'application' | 'task' | 'document';
  title: string;
  status: string | null;
  fields: Array<{ label: string; value: string }>;
  related: Array<{ kind: string; id: string; label: string }>;
  archivedAt: string | null;
  createdAt: string;
  updatedAt: string;
};

type HistoryEvent = {
  id: string;
  action: string;
  changes: Record<string, { from: unknown; to: unknown }>;
  note: string | null;
  source: string;
  createdAt: string;
};

const TASK_STATUSES = ['pending', 'in_progress', 'waiting_for_documents', 'under_review', 'completed', 'rejected', 'cancelled'];
const APPLICATION_STATUSES = ['pending', 'in_progress', 'waiting_for_documents', 'submitted', 'under_review', 'approved', 'completed', 'rejected', 'cancelled'];

/** What the correction form edits per section (the API keeps the old values in history). */
const EDITABLE: Record<Exclude<RecordSection, 'documents'>, Array<{ key: string; label: string; type?: 'status' | 'date' | 'long' }>> = {
  tasks: [{ key: 'title', label: 'Title' }, { key: 'status', label: 'Status', type: 'status' }, { key: 'description', label: 'Description', type: 'long' }, { key: 'deadline', label: 'Deadline', type: 'date' }, { key: 'lastError', label: 'Last error', type: 'long' }],
  companies: [{ key: 'name', label: 'Name' }, { key: 'tradeLicenceNumber', label: 'Trade licence' }, { key: 'tradeLicenceExpiry', label: 'Licence expiry', type: 'date' }, { key: 'notes', label: 'Notes', type: 'long' }],
  employees: [{ key: 'fullName', label: 'Name' }, { key: 'position', label: 'Position' }, { key: 'visaExpiry', label: 'Visa expiry', type: 'date' }, { key: 'emiratesIdExpiry', label: 'Emirates ID expiry', type: 'date' }, { key: 'labourCardExpiry', label: 'Labour card expiry', type: 'date' }, { key: 'notes', label: 'Notes', type: 'long' }],
  applications: [{ key: 'status', label: 'Status', type: 'status' }, { key: 'referenceNumber', label: 'Reference' }, { key: 'submittedOn', label: 'Submitted', type: 'date' }, { key: 'decidedOn', label: 'Decided', type: 'date' }, { key: 'rejectionReason', label: 'Rejection reason', type: 'long' }, { key: 'notes', label: 'Notes', type: 'long' }],
};

const FIELD_LABEL_TO_KEY: Record<string, string> = {
  Description: 'description', Deadline: 'deadline', 'Last error': 'lastError', 'Trade licence': 'tradeLicenceNumber', 'Licence expiry': 'tradeLicenceExpiry',
  Notes: 'notes', Position: 'position', 'Visa expiry': 'visaExpiry', 'Emirates ID expiry': 'emiratesIdExpiry', 'Labour card expiry': 'labourCardExpiry',
  Reference: 'referenceNumber', Submitted: 'submittedOn', Decided: 'decidedOn', 'Rejection reason': 'rejectionReason',
};

function errorText(error: unknown): string {
  const data = (error as { data?: { error?: unknown } } | undefined)?.data;
  return typeof data?.error === 'string' ? data.error : 'Something went wrong. Please try again.';
}

const label = (value: string) => value.replaceAll('_', ' ');

export async function fileToBase64(file: File): Promise<string> {
  const bytes = new Uint8Array(await file.arrayBuffer());
  let binary = '';
  for (let index = 0; index < bytes.length; index += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(index, index + 0x8000));
  }
  return btoa(binary);
}

export function RecordsSection({ section, onNotice }: { section: RecordSection; onNotice: (message: string) => void }) {
  const { armed, confirm } = useTwoStepConfirm();
  const [search, setSearch] = useState('');
  const [status, setStatus] = useState('');
  const [includeArchived, setIncludeArchived] = useState(false);
  const [records, setRecords] = useState<RecordView[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [history, setHistory] = useState<{ id: string; events: HistoryEvent[] | null } | null>(null);
  const [editing, setEditing] = useState<{ id: string; values: Record<string, string> } | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const requestId = useRef(0);

  const statuses = section === 'tasks' ? TASK_STATUSES : section === 'applications' ? APPLICATION_STATUSES : [];

  const load = useCallback(async () => {
    const current = ++requestId.current;
    setLoading(true);
    setError(null);
    const params = new URLSearchParams();
    if (search.trim()) params.set('query', search.trim());
    if (status) params.set('status', status);
    if (includeArchived) params.set('includeArchived', 'true');
    try {
      const rows = await customFetch<RecordView[]>(`/api/records/${section}?${params.toString()}`, { method: 'GET' });
      if (current === requestId.current) setRecords(rows);
    } catch (failure) {
      if (current === requestId.current) setError(errorText(failure));
    } finally {
      if (current === requestId.current) setLoading(false);
    }
  }, [section, search, status, includeArchived]);

  useEffect(() => {
    setHistory(null);
    setEditing(null);
    const timer = window.setTimeout(() => void load(), 200);
    return () => window.clearTimeout(timer);
  }, [load]);

  useEffect(() => {
    setSearch('');
    setStatus('');
    setIncludeArchived(false);
  }, [section]);

  const act = async (work: () => Promise<unknown>, success: string) => {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      await work();
      onNotice(success);
      await load();
    } catch (failure) {
      setError(errorText(failure));
    } finally {
      setBusy(false);
    }
  };

  const toggleHistory = async (record: RecordView) => {
    if (history?.id === record.id) {
      setHistory(null);
      return;
    }
    setHistory({ id: record.id, events: null });
    try {
      const events = await customFetch<HistoryEvent[]>(`/api/records/${section}/${record.id}/history`, { method: 'GET' });
      setHistory({ id: record.id, events });
    } catch (failure) {
      setHistory(null);
      setError(errorText(failure));
    }
  };

  const startEdit = (record: RecordView) => {
    if (section === 'documents') return;
    const values: Record<string, string> = {};
    for (const field of EDITABLE[section]) values[field.key] = '';
    if ('title' in values) values.title = record.title;
    if ('name' in values) values.name = record.title;
    if ('fullName' in values) values.fullName = record.title;
    if ('status' in values) values.status = record.status ?? '';
    for (const field of record.fields) {
      const key = FIELD_LABEL_TO_KEY[field.label];
      if (key && key in values) values[key] = field.value;
    }
    setEditing({ id: record.id, values });
  };

  const saveEdit = (record: RecordView) => {
    if (!editing || section === 'documents') return;
    const original = { ...editing.values };
    const body: Record<string, string | null> = {};
    for (const field of EDITABLE[section]) {
      const value = editing.values[field.key]?.trim() ?? '';
      const before = field.key === 'status' ? record.status ?? '' : ['title', 'name', 'fullName'].includes(field.key) ? record.title
        : record.fields.find((item) => FIELD_LABEL_TO_KEY[item.label] === field.key)?.value ?? '';
      if (value === before) continue;
      body[field.key] = value === '' ? null : value;
    }
    if (Object.keys(body).length === 0) {
      setEditing(null);
      return;
    }
    void act(async () => {
      await customFetch(`/api/records/${section}/${record.id}`, { method: 'PATCH', body: JSON.stringify(body) });
      setEditing(null);
    }, 'Correction saved. The previous values are kept in the history.').catch(() => setEditing({ id: record.id, values: original }));
  };

  const upload = async (file: File | undefined) => {
    if (!file) return;
    if (file.size > 5 * 1024 * 1024) {
      setError('Documents can be at most 5 MB.');
      return;
    }
    await act(async () => {
      const contentBase64 = await fileToBase64(file);
      const result = await customFetch<{ record: RecordView; created: boolean }>('/api/documents', {
        method: 'POST',
        body: JSON.stringify({ filename: file.name, mimeType: file.type || 'application/octet-stream', contentBase64 }),
      });
      if (!result.created) throw { data: { error: `"${file.name}" is already stored (same content).` } };
    }, `"${file.name}" stored.`);
    if (fileInput.current) fileInput.current.value = '';
  };

  return (
    <>
      <div className="flex flex-wrap items-center gap-2 border-b border-[hsl(var(--border)/0.55)] px-5 py-3 sm:px-7">
        <div className="relative min-w-[160px] flex-1">
          <Search size={13} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-[hsl(var(--muted-foreground))]" />
          <input
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            placeholder={`Search ${section}...`}
            className="h-9 w-full rounded-lg border border-[hsl(var(--border))] bg-[hsl(var(--card)/0.55)] pl-8 pr-3 text-[12px] outline-none placeholder:text-[hsl(var(--muted-foreground)/0.7)] focus:border-[hsl(var(--primary)/0.65)]"
            aria-label={`Search ${section}`}
            data-testid="input-records-search"
          />
        </div>
        {statuses.length > 0 && (
          <select
            value={status}
            onChange={(event) => setStatus(event.target.value)}
            className="h-9 max-w-[150px] rounded-lg border border-[hsl(var(--border))] bg-[hsl(var(--card)/0.55)] px-2 text-[11px] outline-none focus:border-[hsl(var(--primary)/0.65)]"
            aria-label="Filter by status"
            data-testid="select-records-status"
          >
            <option value="">any status</option>
            {statuses.map((item) => <option key={item} value={item}>{label(item)}</option>)}
          </select>
        )}
        <label className="flex items-center gap-1.5 font-mono text-[9px] uppercase tracking-[0.1em] text-[hsl(var(--muted-foreground))]">
          <input type="checkbox" checked={includeArchived} onChange={(event) => setIncludeArchived(event.target.checked)} data-testid="checkbox-records-archived" />
          archived
        </label>
      </div>

      <div className="flex items-center justify-between px-5 py-3 sm:px-7">
        <span className="font-mono text-[9px] uppercase tracking-[0.13em] text-[hsl(var(--muted-foreground))]" data-testid="text-records-count">
          {loading ? 'loading' : `${records.length} ${section}`}
        </span>
        {section === 'documents' && (
          <>
            <input ref={fileInput} type="file" className="hidden" onChange={(event) => void upload(event.target.files?.[0])} data-testid="input-document-file" />
            <button
              type="button"
              onClick={() => fileInput.current?.click()}
              disabled={busy}
              className="flex items-center gap-1.5 rounded-full bg-[hsl(var(--primary))] px-3 py-1.5 text-[10px] font-bold text-[hsl(var(--primary-foreground))] disabled:opacity-50"
              data-testid="button-upload-document"
            >
              <Upload size={11} />
              upload
            </button>
          </>
        )}
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto px-5 pb-6 sm:px-7">
        {error && (
          <div className="mb-3 flex items-start justify-between gap-2 rounded-[13px] border border-[hsl(var(--destructive)/0.25)] bg-[hsl(var(--destructive)/0.07)] px-3 py-3 text-[11px] leading-relaxed" data-testid="text-records-error">
            <span>{error}</span>
            <button type="button" onClick={() => setError(null)} aria-label="Dismiss error"><X size={12} /></button>
          </div>
        )}
        {!loading && !error && records.length === 0 && (
          <div className="grid min-h-[200px] place-items-center rounded-[15px] border border-dashed border-[hsl(var(--border))] px-8 text-center" data-testid="text-records-empty">
            <div>
              <p className="text-[13px] font-semibold">{search || status ? `No matching ${section}` : `No ${section} saved yet`}</p>
              <p className="mt-1.5 text-[11px] leading-relaxed text-[hsl(var(--muted-foreground))]">
                {section === 'documents' ? 'Upload a document to store it.' : 'Tell Jarvis about them in chat and it will save them here.'}
              </p>
            </div>
          </div>
        )}
        <div className="space-y-2.5">
          {records.map((record) => (
            <article
              key={record.id}
              className={`rounded-[15px] border border-[hsl(var(--border)/0.8)] bg-[hsl(var(--card)/0.68)] p-3.5 ${record.archivedAt ? 'opacity-60' : ''}`}
              data-testid={`record-${record.id}`}
            >
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <p className="text-[13px] font-semibold leading-snug">{record.title}</p>
                  <div className="mt-1 flex flex-wrap gap-1">
                    {record.status && (
                      <span className="rounded-full bg-[hsl(var(--primary)/0.1)] px-2 py-0.5 font-mono text-[8px] uppercase tracking-[0.11em] text-[hsl(var(--primary))]">{label(record.status)}</span>
                    )}
                    {record.archivedAt && (
                      <span className="rounded-full bg-[hsl(var(--muted))] px-2 py-0.5 font-mono text-[8px] uppercase tracking-[0.11em]">archived</span>
                    )}
                    {record.related.map((link) => (
                      <span key={`${link.kind}-${link.id}`} className="rounded-full border border-[hsl(var(--border))] px-2 py-0.5 text-[9px]">{link.kind}: {link.label}</span>
                    ))}
                  </div>
                </div>
                <div className="flex shrink-0 items-center gap-0.5">
                  <button type="button" onClick={() => void toggleHistory(record)} className="rounded-md p-1.5 text-[hsl(var(--muted-foreground))] hover:bg-[hsl(var(--muted))]" aria-label="Show history" data-testid={`button-history-${record.id}`}><History size={12} /></button>
                  {section !== 'documents' && (
                    <button type="button" onClick={() => startEdit(record)} className="rounded-md p-1.5 text-[hsl(var(--muted-foreground))] hover:bg-[hsl(var(--muted))]" aria-label="Correct" data-testid={`button-correct-${record.id}`}><Edit3 size={12} /></button>
                  )}
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void act(() => customFetch(`/api/records/${section}/${record.id}/archive`, { method: 'POST', body: JSON.stringify({ archived: !record.archivedAt }) }), record.archivedAt ? 'Restored.' : 'Archived. Jarvis will no longer use it in answers.')}
                    className="rounded-md p-1.5 text-[hsl(var(--muted-foreground))] hover:bg-[hsl(var(--muted))]"
                    aria-label={record.archivedAt ? 'Restore' : 'Archive'}
                    data-testid={`button-archive-${record.id}`}
                  >
                    {record.archivedAt ? <ArchiveRestore size={12} /> : <Archive size={12} />}
                  </button>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => confirm(record.id, () => void act(() => customFetch(`/api/records/${section}/${record.id}?confirm=true`, { method: 'DELETE' }), 'Deleted.'))}
                    className="rounded-md p-1.5 text-[hsl(var(--muted-foreground))] hover:bg-[hsl(var(--destructive)/0.1)] hover:text-[hsl(var(--destructive))]"
                    aria-label={armed === record.id ? `Confirm permanent delete of ${record.title}` : 'Delete'}
                    title={armed === record.id ? 'Click again to delete permanently (history is kept; archive instead if you may need it)' : 'Delete'}
                    data-testid={`button-delete-${record.id}`}
                  >
                    {armed === record.id ? <span className="text-[10px] font-bold text-[hsl(var(--destructive))]">Delete?</span> : <Trash2 size={12} />}
                  </button>
                </div>
              </div>

              {editing?.id === record.id && section !== 'documents' ? (
                <div className="mt-3 space-y-2 rounded-[12px] border border-[hsl(var(--primary)/0.3)] bg-[hsl(var(--primary)/0.05)] p-3" data-testid={`form-correct-${record.id}`}>
                  {EDITABLE[section].map((field) => (
                    <label key={field.key} className="block text-[10px] font-semibold text-[hsl(var(--muted-foreground))]">
                      {field.label}
                      {field.type === 'status' ? (
                        <select
                          value={editing.values[field.key] ?? ''}
                          onChange={(event) => setEditing({ id: record.id, values: { ...editing.values, [field.key]: event.target.value } })}
                          className="mt-1 h-8 w-full rounded-md border border-[hsl(var(--border))] bg-[hsl(var(--background))] px-2 text-[12px] font-normal text-[hsl(var(--foreground))]"
                        >
                          {statuses.map((item) => <option key={item} value={item}>{label(item)}</option>)}
                        </select>
                      ) : field.type === 'long' ? (
                        <textarea
                          value={editing.values[field.key] ?? ''}
                          onChange={(event) => setEditing({ id: record.id, values: { ...editing.values, [field.key]: event.target.value } })}
                          rows={2}
                          className="mt-1 w-full rounded-md border border-[hsl(var(--border))] bg-[hsl(var(--background))] px-2 py-1 text-[12px] font-normal text-[hsl(var(--foreground))]"
                        />
                      ) : (
                        <input
                          type={field.type === 'date' ? 'date' : 'text'}
                          value={editing.values[field.key] ?? ''}
                          onChange={(event) => setEditing({ id: record.id, values: { ...editing.values, [field.key]: event.target.value } })}
                          className="mt-1 h-8 w-full rounded-md border border-[hsl(var(--border))] bg-[hsl(var(--background))] px-2 text-[12px] font-normal text-[hsl(var(--foreground))]"
                        />
                      )}
                    </label>
                  ))}
                  <div className="flex justify-end gap-2 pt-1">
                    <button type="button" onClick={() => setEditing(null)} className="rounded-full border border-[hsl(var(--border))] px-3 py-1 text-[10px] font-bold">cancel</button>
                    <button type="button" disabled={busy} onClick={() => saveEdit(record)} className="flex items-center gap-1 rounded-full bg-[hsl(var(--secondary))] px-3 py-1 text-[10px] font-bold text-[hsl(var(--secondary-foreground))] disabled:opacity-50" data-testid={`button-save-correction-${record.id}`}>
                      <Save size={10} /> save
                    </button>
                  </div>
                </div>
              ) : (
                record.fields.length > 0 && (
                  <dl className="mt-2.5 space-y-1">
                    {record.fields.map((field) => (
                      <div key={field.label} className="text-[11px] leading-relaxed">
                        <dt className="inline font-semibold text-[hsl(var(--muted-foreground))]">{field.label}: </dt>
                        <dd className="inline whitespace-pre-wrap">{field.value}</dd>
                      </div>
                    ))}
                  </dl>
                )
              )}

              {history?.id === record.id && (
                <div className="mt-3 border-t border-[hsl(var(--border)/0.6)] pt-2" data-testid={`history-${record.id}`}>
                  {history.events === null ? (
                    <p className="text-[10px] text-[hsl(var(--muted-foreground))]">loading history…</p>
                  ) : history.events.length === 0 ? (
                    <p className="text-[10px] text-[hsl(var(--muted-foreground))]">No history recorded.</p>
                  ) : (
                    <ol className="space-y-1.5">
                      {history.events.map((event) => (
                        <li key={event.id} className="text-[10px] leading-relaxed">
                          <span className="font-mono uppercase tracking-[0.08em] text-[hsl(var(--primary))]">{label(event.action)}</span>
                          <span className="text-[hsl(var(--muted-foreground))]"> · {new Date(event.createdAt).toLocaleString()} · {event.source}</span>
                          {Object.entries(event.changes).map(([field, change]) => (
                            <div key={field} className="pl-2">{field}: {String(change.from ?? '—')} → {String(change.to ?? '—')}</div>
                          ))}
                          {event.note && <div className="pl-2 italic">{event.note}</div>}
                        </li>
                      ))}
                    </ol>
                  )}
                </div>
              )}

              <p className="mt-2.5 font-mono text-[8px] uppercase tracking-[0.1em] text-[hsl(var(--muted-foreground))]">
                created {new Date(record.createdAt).toLocaleDateString()} · updated {new Date(record.updatedAt).toLocaleString()}
              </p>
            </article>
          ))}
        </div>
      </div>
    </>
  );
}
