import { CodingAgentPanel } from "./coding-agent-panel";
import { useEffect, useState } from 'react';

type Draft = { text: string; saved: string };
type Reminder = { id: string; text: string; dueAt: string; state: string; detail?: string };

async function request<T>(path: string, method = 'GET', body?: unknown): Promise<T> {
  const response = await fetch('/api' + path, {
    method, ...(body === undefined ? {} : { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }),
  });
  if (!response.ok) throw new Error('Request failed. Check the Jarvis API and try again.');
  return response.status === 204 ? undefined as T : await response.json() as T;
}

function FileTree({ names, open, prefix = '' }: { names: string[]; open: (name: string) => void; prefix?: string }) {
  const children = [...new Set(names.map(name => name.slice(prefix.length).split('/')[0]))].sort();
  return <div className="flex flex-col gap-1">{children.map(child => {
    const path = prefix + child;
    const nested = names.filter(name => name.startsWith(path + '/'));
    return nested.length ? <details key={path} open className="pl-2 text-sm">
      <summary className="cursor-pointer font-semibold">{child}</summary>
      <FileTree names={nested} open={open} prefix={path + '/'} />
    </details> : <button key={path} type="button" onClick={() => open(path)} className="rounded px-3 py-1 text-left text-sm hover:bg-[hsl(var(--muted))]">{child}</button>;
  })}</div>;
}
export function WorkspacePanel({ onClose }: { onClose: () => void }) {
  const [section, setSection] = useState<'agent' | 'workspace' | 'reminders'>('agent');
  const [files, setFiles] = useState<string[]>([]);
  const [drafts, setDrafts] = useState<Record<string, Draft>>({});
  const [current, setCurrent] = useState('');
  const [newName, setNewName] = useState('');
  const [command, setCommand] = useState('');
  const [terminal, setTerminal] = useState('');
  const [instruction, setInstruction] = useState('');
  const [proposal, setProposal] = useState<{ name: string; text: string; explanation: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const [reminders, setReminders] = useState<Reminder[]>([]);
  const [telegram, setTelegram] = useState(false);
  const [reminderText, setReminderText] = useState('');
  const [due, setDue] = useState('');
  const field = 'rounded-lg border border-[hsl(var(--border))] bg-transparent p-2 text-sm';
  const button = 'rounded-lg border border-[hsl(var(--border))] px-3 py-2 text-sm hover:bg-[hsl(var(--muted))] disabled:opacity-50';

  function report(error: unknown) { setNotice(error instanceof Error ? error.message : 'Request failed.'); }
  async function refreshFiles() { setFiles((await request<{ files: string[] }>('/workspace/files')).files); }
  async function refreshReminders() {
    const data = await request<{ reminders: Reminder[]; telegram: boolean }>('/reminders');
    setReminders(data.reminders); setTelegram(data.telegram);
  }
  useEffect(() => { void refreshFiles().catch(report); void refreshReminders().catch(report); }, []);
  async function open(name: string) {
    if (!drafts[name]) {
      const data = await request<{ text: string }>('/workspace/file?name=' + encodeURIComponent(name));
      setDrafts(previous => ({ ...previous, [name]: { text: data.text, saved: data.text } }));
    }
    setCurrent(name); setProposal(null);
  }
  function create() {
    const name = newName.trim();
    if (!name || files.includes(name) || drafts[name]) { setNotice('Enter a new relative file name.'); return; }
    setDrafts(previous => ({ ...previous, [name]: { text: '', saved: '' } }));
    setCurrent(name); setNewName(''); setProposal(null);
  }
  async function save() {
    if (!current) return;
    const name = current, text = drafts[name].text;
    await request('/workspace/file', 'PUT', { name, text });
    setDrafts(previous => ({ ...previous, [name]: { ...previous[name], saved: text } }));
    await refreshFiles(); setNotice('File saved.');
  }
  async function run() {
    if (!command.trim() || busy) return;
    setBusy(true); setTerminal(previous => previous + '\n> ' + command + '\nRunning…\n');
    try {
      const result = await request<{ output: string; exitCode: number | null }>('/workspace/command', 'POST', { command });
      setTerminal(previous => previous + result.output + '\nExit code: ' + result.exitCode + '\n');
      setCommand('');
    } finally { setBusy(false); }
  }
  async function propose() {
    if (!current || !instruction.trim()) return;
    const name = current;
    setBusy(true); setProposal(null);
    try {
      const data = await request<{ text: string; explanation: string }>('/workspace/propose', 'POST', {
        name, text: drafts[name].text, instruction,
      });
      setProposal({ name, ...data });
    } finally { setBusy(false); }
  }
  async function addReminder() {
    const date = new Date(due);
    if (!reminderText.trim() || !Number.isFinite(date.getTime()) || date.getTime() <= Date.now()) {
      setNotice('Enter a message and a future time.'); return;
    }
    await request('/reminders', 'POST', { text: reminderText, dueAt: date.toISOString() });
    setReminderText(''); setDue(''); await refreshReminders(); setNotice('Reminder scheduled.');
  }
  return (
    <div className="fixed inset-0 z-50 flex justify-center bg-black/60 p-2 sm:p-5" onMouseDown={event => {
      if (event.target === event.currentTarget && !busy) onClose();
    }}>
      <section role="dialog" aria-modal="true" aria-label="Jarvis workspace" className="flex h-full w-full max-w-6xl flex-col gap-3 overflow-auto rounded-xl border border-[hsl(var(--border))] bg-[hsl(var(--background))] p-4">
        <header className="flex flex-wrap items-center gap-2">
          <h2 className="mr-auto text-xl font-bold">Jarvis workspace</h2>
          <button className={button} onClick={() => setSection('agent')}>Coding agent</button>
          <button className={button} onClick={() => setSection('workspace')}>IDE &amp; terminal</button>
          <button className={button} onClick={() => { setSection('reminders'); void refreshReminders().catch(report); }}>Reminders</button>
          <button className={button} disabled={busy} onClick={onClose}>Close</button>
        </header>
        {notice && <p role="status" className="text-sm">{notice}</p>}
        {section === 'agent' ? <CodingAgentPanel onFilesChanged={names => {
          const dirty = names.filter(name => drafts[name] && drafts[name].text !== drafts[name].saved);
          const clean = names.filter(name => !dirty.includes(name));
          setDrafts(previous => Object.fromEntries(Object.entries(previous).filter(([name]) => !clean.includes(name))));
          if (clean.includes(current)) setCurrent('');
          setProposal(null);
          if (dirty.length) setNotice('Unsaved editor drafts were kept. Review them before saving over agent changes.');
          void refreshFiles().catch(report);
        }} openEditor={() => setSection('workspace')} /> : section === 'workspace' ? <>
          <div className="flex min-h-64 flex-1 flex-col gap-3 md:flex-row">
            <aside className="flex w-full flex-col gap-2 overflow-auto md:w-56">
              <h3 className="font-semibold">Project files</h3>
              <input className={field} placeholder="src/file.ts" value={newName} onChange={event => setNewName(event.target.value)} />
              <button className={button} onClick={create}>New file</button>
              <FileTree names={[...new Set([...files, ...Object.keys(drafts)])]} open={name => void open(name).catch(report)} />
            </aside>
            <div className="flex min-w-0 flex-1 flex-col gap-2">
              <div className="flex flex-wrap gap-1">
                {Object.keys(drafts).map(name => <button key={name} className={button + (name === current ? ' font-bold' : '')} onClick={() => { setCurrent(name); setProposal(null); }}>{name}{drafts[name].text !== drafts[name].saved ? ' *' : ''}</button>)}
              </div>
              {current ? <>
                <textarea aria-label="Code editor" spellCheck={false} className={field + ' min-h-48 flex-1 font-mono'} value={drafts[current]?.text ?? ''} maxLength={80000} onChange={event => setDrafts(previous => ({ ...previous, [current]: { ...previous[current], text: event.target.value } }))} />
                <button className={button} disabled={busy} onClick={() => void save().catch(report)}>Save file</button>
                <div className="flex gap-2">
                  <input className={field + ' flex-1'} placeholder="Ask Jarvis to edit this file" value={instruction} onChange={event => setInstruction(event.target.value)} />
                  <button className={button} disabled={busy} onClick={() => void propose().catch(report)}>Propose</button>
                </div>
                {proposal && <div className="flex flex-col gap-2 rounded-lg border p-3">
                  <p className="text-sm">{proposal.explanation}</p>
                  <pre className="max-h-56 overflow-auto text-xs">{proposal.text}</pre>
                  <button className={button} onClick={() => {
                    setDrafts(previous => ({ ...previous, [proposal.name]: { ...previous[proposal.name], text: proposal.text } }));
                    setProposal(null); setNotice('Proposal applied to the editor. Save to write it to disk.');
                  }}>Apply to editor</button>
                  <button className={button} onClick={() => setProposal(null)}>Discard</button>
                </div>}
              </> : <p className="text-sm">Create or open a project file to edit it.</p>}
            </div>
          </div>
          <section className="flex flex-col gap-2">
            <h3 className="font-semibold">Local terminal</h3>
            <pre aria-live="polite" className="h-32 overflow-auto rounded-lg bg-black/80 p-3 text-xs text-green-100">{terminal || 'Command output appears here.'}</pre>
            <form className="flex gap-2" onSubmit={event => { event.preventDefault(); void run().catch(report); }}>
              <input className={field + ' flex-1 font-mono'} value={command} onChange={event => setCommand(event.target.value)} placeholder="Enter a command" />
              <button className={button} disabled={busy || !command.trim()}>Run</button>
            </form>
            <p className="text-xs">Commands run on the API machine in the project folder. Each command has a 60-second limit. Interactive programs are unsupported.</p>
          </section>
        </> : <section className="flex flex-col gap-3">
          <p className="text-sm">Telegram reminders require the API and bot to be running. Phone calls are unavailable without a separate provider.</p>
          <p className="text-sm">Telegram {telegram ? 'running' : 'not running'}</p>
          <input className={field} value={reminderText} maxLength={1000} onChange={event => setReminderText(event.target.value)} placeholder="Wake-up reminder message" />
          <input className={field} type="datetime-local" value={due} onChange={event => setDue(event.target.value)} />
          <button className={button} onClick={() => void addReminder().catch(report)}>Schedule reminder</button>
          {reminders.map(item => <div key={item.id} className="flex items-center gap-2 rounded-lg border p-3 text-sm">
            <span className="flex-1">{new Date(item.dueAt).toLocaleString()} · {item.state} · {item.text}{item.detail ? ' · ' + item.detail : ''}</span>
            <button className={button} onClick={() => void request('/reminders/' + item.id, 'DELETE').then(refreshReminders).catch(report)}>Remove</button>
          </div>)}
        </section>}
      </section>
    </div>
  );
}
