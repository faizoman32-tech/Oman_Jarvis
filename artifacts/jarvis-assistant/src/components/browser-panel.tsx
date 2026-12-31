import { useCallback, useEffect, useState } from 'react';
import { Camera, Globe, Monitor, RefreshCw, Smartphone, X } from 'lucide-react';
import { customFetch } from '../../../../lib/api-client-react/src/custom-fetch';

type Engine = 'chrome' | 'edge' | 'firefox';
type Session = { sessionId: string; engine: Engine; url: string; title: string; mobile: boolean };
type Control = { selector: string; label: string; tag: string };
type Page = { session: Session; text: string; controls: Control[] };
type Target = { sessionId: string; expectedUrl: string; selector: string; label: string };
type Action = { kind: 'click'; target: Target } | { kind: 'type'; target: Target & { text: string } };
type Pending = { id: string; expiresAt: number; action: Action };
type History = { time: string; description: string };
const HISTORY_KEY = 'jarvis-browser-activity-v1';

function loadHistory(): History[] {
  try {
    const value: unknown = JSON.parse(window.sessionStorage.getItem(HISTORY_KEY) ?? '[]');
    if (!Array.isArray(value)) return [];
    return value.filter((item): item is History => Boolean(item && typeof item === 'object' && typeof item.time === 'string' && typeof item.description === 'string')).slice(0, 50);
  } catch { return []; }
}

const button = 'rounded-xl border border-[hsl(var(--border))] px-3 py-2 text-xs font-semibold transition-colors hover:bg-[hsl(var(--muted))] disabled:opacity-50';
const field = 'w-full rounded-xl border border-[hsl(var(--border))] bg-[hsl(var(--card))] px-3 py-2 text-sm outline-none focus:ring-2 focus:ring-[hsl(var(--ring))]';

function post<T>(url: string, data?: unknown): Promise<T> {
  return customFetch<T>(url, { method: 'POST', ...(data === undefined ? {} : { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data) }) });
}

function messageOf(error: unknown): string {
  if (error && typeof error === 'object' && 'data' in error) {
    const data = error.data;
    if (data && typeof data === 'object' && 'error' in data && typeof data.error === 'string') return data.error;
  }
  return 'The browser request failed. Check that the Jarvis API and browser setup are running.';
}

export function BrowserPanel({ onClose }: { onClose: () => void }) {
  const [sessions, setSessions] = useState<Session[]>([]);
  const [selected, setSelected] = useState<string | null>(null);
  const [page, setPage] = useState<Page | null>(null);
  const [url, setUrl] = useState('');
  const [engine, setEngine] = useState<Engine>('chrome');
  const [mobile, setMobile] = useState(false);
  const [live, setLive] = useState(false);
  const [image, setImage] = useState<string | null>(null);
  const [imageVersion, setImageVersion] = useState(0);
  const [controlIndex, setControlIndex] = useState('');
  const [text, setText] = useState('');
  const [pending, setPending] = useState<Pending | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [history, setHistory] = useState<History[]>(loadHistory);
  const log = (description: string) => setHistory((items) => [{ time: new Date().toLocaleTimeString(), description }, ...items].slice(0, 50));

  useEffect(() => {
    try { window.sessionStorage.setItem(HISTORY_KEY, JSON.stringify(history)); } catch { /* Storage may be unavailable. */ }
  }, [history]);

  const loadSessions = useCallback(async () => {
    const list = await customFetch<Session[]>('/api/browser/sessions');
    setSessions(list);
    return list;
  }, []);

  const readPage = useCallback(async (id: string) => {
    const result = await customFetch<Page>(`/api/browser/sessions/${id}/read`);
    setPage(result);
    return result;
  }, []);

  const capture = useCallback(async (id: string) => {
    const result = await post<{ imageUrl: string }>(`/api/browser/sessions/${id}/capture`);
    setImage(result.imageUrl);
    setImageVersion(Date.now());
  }, []);

  useEffect(() => {
    void loadSessions().then((list) => { if (list[0]) setSelected(list[0].sessionId); }).catch((err: unknown) => setError(messageOf(err)));
  }, [loadSessions]);

  useEffect(() => {
    setPage(null); setImage(null); setControlIndex(''); setPending(null);
    if (!selected) return;
    let active = true;
    void readPage(selected).then(() => { if (active) void capture(selected).catch((err: unknown) => setError(messageOf(err))); }).catch((err: unknown) => setError(messageOf(err)));
    return () => { active = false; };
  }, [selected, readPage, capture]);

  useEffect(() => {
    if (!live || !selected) return;
    let running = false;
    const timer = window.setInterval(() => {
      if (running) return;
      running = true;
      void capture(selected).catch((err: unknown) => { setError(messageOf(err)); setLive(false); }).finally(() => { running = false; });
    }, 8000);
    return () => window.clearInterval(timer);
  }, [live, selected, capture]);

  useEffect(() => {
    const handler = (event: KeyboardEvent) => { if (event.key === 'Escape') onClose(); };
    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  }, [onClose]);

  const run = async (task: () => Promise<void>) => {
    setBusy(true); setError(null);
    try { await task(); } catch (err) { setError(messageOf(err)); } finally { setBusy(false); }
  };
  const open = () => run(async () => {
    const address = /^https?:\/\//i.test(url.trim()) ? url.trim() : `https://${url.trim()}`;
    const session = await post<Session>('/api/browser/sessions', { url: address, engine, mobile });
    await loadSessions(); setSelected(session.sessionId); setUrl(''); log(`Opened ${session.title || session.url} in ${engine}`);
  });
  const closeSession = () => run(async () => {
    if (!selected) return;
    await customFetch(`/api/browser/sessions/${selected}`, { method: 'DELETE' });
    const list = await loadSessions(); setSelected(list[0]?.sessionId ?? null); log('Closed browser session');
  });
  const refresh = () => run(async () => {
    if (!selected) { await loadSessions(); return; }
    await readPage(selected); await capture(selected); await loadSessions();
  });
  const prepare = (kind: 'click' | 'type') => run(async () => {
    const control = page?.controls[Number(controlIndex)];
    if (!page || !control || controlIndex === '') return;
    const target = { sessionId: page.session.sessionId, expectedUrl: page.session.url, selector: control.selector, label: control.label };
    const action: Action = kind === 'click' ? { kind, target } : { kind, target: { ...target, text } };
    setPending(await post<Pending>('/api/browser/actions', action));
  });
  const decide = (decision: 'approve' | 'reject') => run(async () => {
    if (!pending) return;
    await post(`/api/browser/actions/${pending.id}/${decision}`);
    log(`${decision === 'approve' ? 'Completed' : 'Rejected'} ${pending.action.kind} on ${pending.action.target.label}`);
    setPending(null); setText(''); setControlIndex('');
    if (decision === 'approve' && selected) { await readPage(selected); await capture(selected); await loadSessions(); }
  });

  return (
    <div className="fixed inset-0 z-50 flex justify-end bg-black/55 backdrop-blur-[2px]" onMouseDown={(event) => { if (event.target === event.currentTarget) onClose(); }}>
      <section role="dialog" aria-modal="true" aria-label="Browser dashboard" className="flex h-full w-full max-w-[880px] flex-col bg-[hsl(var(--background))] shadow-2xl">
        <header className="flex items-center justify-between border-b border-[hsl(var(--border))] px-4 py-4 sm:px-6">
          <div><p className="font-mono text-[10px] uppercase tracking-widest text-[hsl(var(--muted-foreground))]">Jarvis workspace</p><h2 className="flex items-center gap-2 font-serif text-2xl font-bold"><Globe size={20} /> Browser dashboard</h2></div>
          <button type="button" className={button} onClick={onClose} aria-label="Close browser dashboard"><X size={18} /></button>
        </header>
        <div className="min-h-0 flex-1 space-y-5 overflow-y-auto p-4 sm:p-6">
          <form className="space-y-3 rounded-2xl border border-[hsl(var(--border))] p-4" onSubmit={(event) => { event.preventDefault(); if (url.trim()) void open(); }}>
            <label className="block text-xs font-semibold">Website address<input className={`${field} mt-1`} type="text" placeholder="https://example.com" value={url} onChange={(event) => setUrl(event.target.value)} required /></label>
            <div className="flex flex-wrap items-end gap-3">
              <label className="min-w-32 flex-1 text-xs font-semibold">Browser<select className={`${field} mt-1`} value={engine} onChange={(event) => setEngine(event.target.value as Engine)}><option value="chrome">Chrome</option><option value="edge">Edge</option><option value="firefox">Firefox</option></select></label>
              <button type="button" className={button} onClick={() => setMobile(!mobile)} aria-pressed={mobile}>{mobile ? <Smartphone size={15} /> : <Monitor size={15} />}</button>
              <button type="submit" className={button} disabled={busy || !url.trim()}>Open website</button>
            </div>
          </form>
          {error && <p role="alert" className="rounded-xl bg-[hsl(var(--destructive)/0.12)] p-3 text-sm text-[hsl(var(--destructive))]">{error}</p>}
          <div className="flex flex-wrap items-center gap-2">
            <label className="min-w-40 flex-1 text-xs font-semibold">Browser session<select className={`${field} mt-1`} value={selected ?? ''} onChange={(event) => setSelected(event.target.value || null)}><option value="">Select a session</option>{sessions.map((session) => <option key={session.sessionId} value={session.sessionId}>{session.engine} · {session.title || session.url}</option>)}</select></label>
            <button type="button" className={button} disabled={busy} onClick={() => void refresh()} aria-label="Refresh browser"><RefreshCw size={15} /></button>
            <button type="button" className={button} disabled={busy || !selected} onClick={() => void closeSession()}>Close session</button>
          </div>
          {page && <>
            <div className="rounded-2xl border border-[hsl(var(--border))] p-3">
              <div className="mb-2 flex flex-wrap items-center justify-between gap-2"><div className="min-w-0"><h3 className="truncate text-sm font-bold">{page.session.title || 'Browser page'}</h3><p className="break-all text-xs text-[hsl(var(--muted-foreground))]">{page.session.url}</p></div>
                <div className="flex items-center gap-2"><label className="flex items-center gap-1 text-xs"><input type="checkbox" checked={live} onChange={(event) => setLive(event.target.checked)} /> Auto refresh</label><button type="button" className={button} disabled={busy} onClick={() => void run(() => capture(page.session.sessionId))} aria-label="Capture screenshot"><Camera size={15} /></button></div>
              </div>
              {image && <img src={`${image}?v=${imageVersion}`} alt="Current browser screenshot" className="max-h-[55vh] w-full rounded-lg bg-[hsl(var(--muted))] object-contain" />}
            </div>
            <div className="space-y-3 rounded-2xl border border-[hsl(var(--border))] p-4">
              <h3 className="text-sm font-bold">Page controls</h3>
              <label className="block text-xs font-semibold">Control<select className={`${field} mt-1`} value={controlIndex} onChange={(event) => setControlIndex(event.target.value)}><option value="">Choose a control</option>{page.controls.map((control, index) => <option key={control.selector} value={index}>{control.tag} · {control.label}</option>)}</select></label>
              <label className="block text-xs font-semibold">Text to enter<input className={`${field} mt-1`} value={text} maxLength={1000} onChange={(event) => setText(event.target.value)} /></label>
              <div className="flex gap-2"><button type="button" className={button} disabled={busy || controlIndex === ''} onClick={() => void prepare('click')}>Request click</button><button type="button" className={button} disabled={busy || controlIndex === '' || !text} onClick={() => void prepare('type')}>Request typing</button></div>
            </div>
          </>}
          {pending && <div className="space-y-2 rounded-2xl border border-[hsl(var(--primary))] bg-[hsl(var(--primary)/0.08)] p-4"><h3 className="font-bold">Approve browser action</h3><p className="break-words text-sm">{pending.action.kind === 'click' ? 'Click' : 'Type into'} “{pending.action.target.label}” on {pending.action.target.expectedUrl}</p>{pending.action.kind === 'type' && <p className="break-words text-sm">Text · {pending.action.target.text}</p>}<div className="flex gap-2"><button type="button" className={button} disabled={busy} onClick={() => void decide('approve')}>Approve</button><button type="button" className={button} disabled={busy} onClick={() => void decide('reject')}>Reject</button></div></div>}
          {page && <details className="rounded-xl border border-[hsl(var(--border))] p-3"><summary className="cursor-pointer text-sm font-semibold">Visible page text</summary><p className="mt-2 whitespace-pre-wrap break-words text-xs">{page.text}</p></details>}
          <div className="rounded-xl border border-[hsl(var(--border))] p-3"><h3 className="text-sm font-semibold">Browser activity</h3>{history.length ? <ul className="mt-2 space-y-1 text-xs text-[hsl(var(--muted-foreground))]">{history.map((item, index) => <li key={`${item.time}-${index}`}>{item.time} · {item.description}</li>)}</ul> : <p className="mt-1 text-xs text-[hsl(var(--muted-foreground))]">Browser actions will appear here.</p>}</div>
        </div>
      </section>
    </div>
  );
}
