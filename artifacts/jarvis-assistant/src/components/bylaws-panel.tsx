import { useEffect, useState } from 'react';

export function BylawsPanel({ onClose }: { onClose: () => void }) {
  const [text, setText] = useState('');
  const [message, setMessage] = useState('Loading Bylaws…');
  const [ready, setReady] = useState(false);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    let active = true;
    fetch('/api/bylaws').then(async response => {
      if (!response.ok) throw new Error('Could not load Bylaws.');
      const data = await response.json() as { text: string };
      if (active) { setText(data.text); setReady(true); setMessage(''); }
    }).catch(() => { if (active) setMessage('Could not load Bylaws. Check the Jarvis API.'); });
    return () => { active = false; };
  }, []);

  async function save() {
    setSaving(true);
    try {
      const response = await fetch('/api/bylaws', {
        method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ text }),
      });
      if (!response.ok) throw new Error();
      setMessage('Bylaws saved for new conversations and replies.');
    } catch {
      setMessage('Could not save Bylaws. Please try again.');
    } finally { setSaving(false); }
  }

  return (
    <div className="fixed inset-0 z-50 flex justify-end bg-black/50" onMouseDown={event => {
      if (event.target === event.currentTarget) onClose();
    }}>
      <section role="dialog" aria-modal="true" aria-label="Bylaws" className="flex h-full w-full max-w-lg flex-col gap-4 border-l border-[hsl(var(--border))] bg-[hsl(var(--background))] p-6">
        <div className="flex items-center justify-between">
          <h2 className="text-2xl font-bold">Bylaws</h2>
          <button type="button" onClick={onClose} className="rounded px-3 py-2">Close</button>
        </div>
        <p className="text-sm text-[hsl(var(--muted-foreground))]">Write the rules you want Jarvis to follow. Jarvis should explain conflicts with applicable safety and platform limits.</p>
        <label htmlFor="bylaws-text" className="text-sm font-semibold">Your rules</label>
        <textarea id="bylaws-text" value={text} onChange={event => setText(event.target.value)} maxLength={12000} disabled={!ready || saving} className="min-h-48 flex-1 rounded-lg border border-[hsl(var(--border))] bg-transparent p-3 text-sm" placeholder="Enter your Bylaws here…" />
        <button type="button" onClick={save} disabled={!ready || saving} className="rounded-lg bg-[hsl(var(--primary))] px-4 py-2 font-semibold text-[hsl(var(--primary-foreground))] disabled:opacity-50">{saving ? 'Saving…' : 'Save Bylaws'}</button>
        <p role="status" className="text-sm">{message}</p>
      </section>
    </div>
  );
}
