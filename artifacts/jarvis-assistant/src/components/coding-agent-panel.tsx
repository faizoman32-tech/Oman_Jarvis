import { useEffect, useState } from 'react';

type Change = { name: string; before: string | null; text: string };
type Plan = { id: string; summary: string; changes: Change[]; expiresAt: number };
type Check = 'typecheck' | 'test' | 'build' | 'lint';
type AppStatus = { hasPackage: boolean; scripts: Array<'start' | 'dev'>; state: string; output?: string; exitCode?: number | null };

async function agentRequest<T>(path: string, body?: unknown): Promise<T> {
  const response = await fetch('/api/workspace/agent/' + path, {
    method: body === undefined ? 'GET' : 'POST',
    ...(body === undefined ? {} : { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }),
  });
  const data = await response.json() as T & { error?: string };
  if (!response.ok) throw new Error(data.error || 'The coding agent request failed.');
  return data;
}

export function CodingAgentPanel({ onFilesChanged, openEditor }: { onFilesChanged: (names: string[]) => void; openEditor: () => void }) {
  const [goal, setGoal] = useState('');
  const [planId, setPlanId] = useState('');
  const [app, setApp] = useState<AppStatus | null>(null);
  const [plan, setPlan] = useState<Plan | null>(null);
  const [checks, setChecks] = useState<Check[]>([]);
  const [output, setOutput] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);
  const [applied, setApplied] = useState(false);
  const field = 'rounded-xl border border-[hsl(var(--border))] bg-white p-3 text-sm';
  const button = 'rounded-xl border border-[hsl(var(--border))] bg-white px-4 py-2 text-sm font-semibold disabled:opacity-50';
  const primary = button + ' bg-[hsl(var(--primary))] text-[hsl(var(--primary-foreground))]';
  function fail(error: unknown) { setNotice(error instanceof Error ? error.message : 'Request failed.'); }

  async function refreshApp() {
    setApp(await agentRequest<AppStatus>('app'));
  }
  useEffect(() => {
    void refreshApp().catch(() => undefined);
  }, []);
  useEffect(() => {
    if (app?.state !== 'running') return;
    const timer = window.setInterval(() => { void refreshApp().catch(() => undefined); }, 2000);
    return () => window.clearInterval(timer);
  }, [app?.state]);

  async function loadPlan() {
    if (!planId.trim()) return;
    setBusy(true); setNotice('');
    try {
      const response = await fetch('/api/workspace/agent/plan/' + encodeURIComponent(planId.trim()));
      const data = await response.json() as Plan & { error?: string };
      if (!response.ok) throw new Error(data.error || 'Plan unavailable.');
      setPlan(data); setApplied(false); setNotice('Review the proposed files.');
    } catch (error) { fail(error); }
    finally { setBusy(false); }
  }
  async function launch(script: 'start' | 'dev') {
    setBusy(true); setNotice('');
    try {
      await agentRequest('app', { script });
      await refreshApp();
      setNotice('Project app started. Check its output below.');
    } catch (error) { fail(error); }
    finally { setBusy(false); }
  }
  async function install() {
    setBusy(true); setNotice('Installing project dependencies…');
    try {
      const result = await agentRequest<{ command: string; output: string; exitCode: number | null }>('install', {});
      setOutput(previous => previous + '\n> ' + result.command + '\n' + result.output + '\nExit code: ' + result.exitCode + '\n');
      setNotice(result.exitCode === 0 ? 'Dependencies installed.' : 'Installation did not finish. Review the output.');
    } catch (error) { fail(error); }
    finally { setBusy(false); }
  }
  async function stop() {
    setBusy(true);
    try { await agentRequest('stop', {}); await refreshApp(); }
    catch (error) { fail(error); }
    finally { setBusy(false); }
  }
  async function propose() {
    if (!goal.trim() || busy) return;
    setBusy(true); setNotice(''); setPlan(null); setApplied(false);
    try {
      const feedback = output.slice(-12000);
      const result = await agentRequest<Plan>('plan', { goal, feedback });
      setPlan(result);
      setNotice('Review each proposed file before applying.');
    } catch (error) { fail(error); }
    finally { setBusy(false); }
  }
  async function apply() {
    if (!plan || busy) return;
    setBusy(true); setNotice('');
    try {
      const result = await agentRequest<{ applied: string[] }>('apply', { id: plan.id });
      setApplied(true); setPlan(null);
      setNotice('Saved ' + result.applied.length + ' files.');
      onFilesChanged(result.applied);
      const available = await agentRequest<{ checks: Check[] }>('checks');
      setChecks(available.checks);
      await refreshApp().catch(() => undefined);
    } catch (error) { setPlan(null); fail(error); }
    finally { setBusy(false); }
  }
  async function check(name: Check) {
    setBusy(true); setNotice('Running project ' + name + '…');
    try {
      const result = await agentRequest<{ command: string; output: string; exitCode: number | null }>('check', { check: name });
      setOutput(previous => previous + '\n> ' + result.command + '\n' + result.output + '\nExit code: ' + result.exitCode + '\n');
      setNotice(result.exitCode === 0 ? 'Check passed.' : 'Check did not pass. You can ask the agent to revise using this output.');
    } catch (error) { fail(error); }
    finally { setBusy(false); }
  }
  return <section className="flex min-h-0 flex-1 flex-col gap-3">
    <div className="rounded-2xl bg-gradient-to-r from-pink-200 via-orange-100 to-yellow-100 p-5 text-slate-900">
      <h3 className="text-2xl font-extrabold">Coding agent</h3>
      <p className="mt-1 text-sm">Describe a feature or new app. Jarvis reads the selected project, proposes changes and helps you check the result.</p>
    </div>
    <label className="text-sm font-semibold" htmlFor="coding-goal">What should Jarvis build?</label>
    <textarea id="coding-goal" className={field + ' min-h-28'} value={goal} maxLength={4000} onChange={event => setGoal(event.target.value)} placeholder="Describe the feature, expected behavior and any constraints." />
    <div className="flex flex-wrap gap-2">
      <button className={primary} disabled={busy || !goal.trim()} onClick={() => void propose()}>{busy ? 'Working…' : output ? 'Propose revision' : 'Plan changes'}</button>
      <button className={button} disabled={busy} onClick={openEditor}>Open editor</button>
    </div>
    <details className="rounded-xl border p-3">
      <summary className="cursor-pointer text-sm font-semibold">Load a plan from chat</summary>
      <div className="mt-2 flex gap-2">
        <input className={field + ' min-w-0 flex-1'} value={planId} onChange={event => setPlanId(event.target.value)} placeholder="Plan ID" />
        <button className={button} disabled={busy || !planId.trim()} onClick={() => void loadPlan()}>Load</button>
      </div>
    </details>
    {notice && <p role="status" className="rounded-xl bg-[hsl(var(--muted))] p-3 text-sm">{notice}</p>}
    {plan && <div className="flex flex-col gap-3 rounded-2xl border p-4">
      <h4 className="font-bold">Review proposed changes</h4>
      <p className="whitespace-pre-wrap text-sm">{plan.summary}</p>
      {plan.changes.map(change => <details key={change.name} className="rounded-xl border p-3">
        <summary className="cursor-pointer text-sm font-semibold">{change.name} · {change.before === null ? 'New file' : 'Edit'}</summary>
        {change.before !== null && <details className="mt-2"><summary className="cursor-pointer text-xs">Current file</summary><pre className="max-h-60 overflow-auto whitespace-pre-wrap p-2 text-xs">{change.before}</pre></details>}
        <p className="mt-2 text-xs font-semibold">Proposed file</p>
        <pre className="max-h-72 overflow-auto whitespace-pre-wrap rounded-lg bg-[hsl(var(--muted))] p-3 text-xs">{change.text}</pre>
      </details>)}
      <div className="flex gap-2">
        <button className={primary} disabled={busy} onClick={() => void apply()}>Apply reviewed files</button>
        <button className={button} disabled={busy} onClick={() => setPlan(null)}>Discard</button>
      </div>
    </div>}
    {applied && <div className="flex flex-wrap gap-2">
      {checks.length ? checks.map(name => <button key={name} className={button} disabled={busy} onClick={() => void check(name)}>Run {name}</button>) : <p className="text-sm">No supported package checks found. Use the terminal for other commands.</p>}
    </div>}
    {output && <div><h4 className="font-semibold">Check output</h4><pre className="max-h-60 overflow-auto whitespace-pre-wrap rounded-xl bg-slate-900 p-3 text-xs text-slate-100">{output}</pre>
      <p className="mt-1 text-xs">Propose a revision to use this output as feedback.</p>
    </div>}
    {app && <section className="flex flex-col gap-2 rounded-xl border p-3">
      <h4 className="font-semibold">Project app · {app.state}</h4>
      <div className="flex flex-wrap gap-2">
        {app.hasPackage && <button className={button} disabled={busy || app.state === 'running'} onClick={() => void install()}>Install dependencies</button>}
        {app.state === 'running' ? <button className={button} disabled={busy} onClick={() => void stop()}>Stop app</button> :
          app.scripts.map(script => <button key={script} className={button} disabled={busy} onClick={() => void launch(script)}>Run {script}</button>)}
      </div>
      {app.output && <pre className="max-h-60 overflow-auto whitespace-pre-wrap rounded-lg bg-slate-900 p-3 text-xs text-slate-100">{app.output}</pre>}
      {app.state === 'exited' && <p className="text-xs">Exit code {app.exitCode ?? 'unavailable'}</p>}
    </section>}
    <p className="text-xs text-[hsl(var(--muted-foreground))]">Changes apply to the configured workspace on the API machine. AI requests use your configured provider.</p>
  </section>;
}
