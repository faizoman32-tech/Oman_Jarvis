import { useCallback, useEffect, useState } from 'react';
import { CheckCircle2, CircleAlert, CircleDashed, Link2, Plug, RefreshCw, ShieldCheck, Unplug, Wrench, X } from 'lucide-react';
import { customFetch } from '../../../../lib/api-client-react/src/custom-fetch';
import { useTwoStepConfirm } from '@/lib/two-step-confirm';
import { AvailabilityCard } from '@/components/availability-card';

type TelegramStatus =
  | { configured: false; running: false; reason: string }
  | { configured: true; running: boolean; botUsername: string | null; lastError: string | null; handledMessages: number; ignoredUpdates: number };

type GoogleStatus = {
  configured: boolean;
  configurationProblem: string | null;
  status: 'connected' | 'reconnect_required' | 'error' | 'disconnected';
  accountEmail: string | null;
  connectedAt: string | null;
  lastError: string | null;
};

type ToolInfo = { name: string; description: string; permission: string; risk: 'read_or_low_risk' | 'needs_approval' | 'blocked' };
type Operation = { id: string; service: string; tool: string; target: string | null; status: 'succeeded' | 'failed' | 'verification_failed'; verified: boolean; summary: string; createdAt: string };

type State = 'Connected' | 'Disconnected' | 'Authentication Required' | 'Error' | 'Not set up' | 'Checking';

const stateStyle: Record<State, string> = {
  Connected: 'text-[hsl(152_55%_32%)] bg-[hsl(152_55%_40%/0.12)]',
  Disconnected: 'text-[hsl(var(--muted-foreground))] bg-[hsl(var(--muted))]',
  'Authentication Required': 'text-[hsl(35_85%_35%)] bg-[hsl(38_92%_50%/0.15)]',
  Error: 'text-[hsl(var(--destructive))] bg-[hsl(var(--destructive)/0.12)]',
  'Not set up': 'text-[hsl(var(--muted-foreground))] bg-[hsl(var(--muted))]',
  Checking: 'text-[hsl(var(--muted-foreground))] bg-[hsl(var(--muted))]',
};

function StateBadge({ state }: { state: State }) {
  const Icon = state === 'Connected' ? CheckCircle2 : state === 'Error' || state === 'Authentication Required' ? CircleAlert : CircleDashed;
  return (
    <span className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-bold uppercase tracking-[0.08em] ${stateStyle[state]}`} data-testid={`state-${state}`}>
      <Icon size={11} /> {state}
    </span>
  );
}

function telegramState(status: TelegramStatus | undefined): State {
  if (!status) return 'Checking';
  if (!status.configured) return 'Not set up';
  if (status.lastError) return 'Error';
  return status.running ? 'Connected' : 'Disconnected';
}

function googleState(status: GoogleStatus | undefined): State {
  if (!status) return 'Checking';
  if (!status.configured) return 'Not set up';
  if (status.status === 'connected') return 'Connected';
  if (status.status === 'reconnect_required') return 'Authentication Required';
  if (status.status === 'error') return 'Error';
  return 'Disconnected';
}

const operationLabel: Record<Operation['status'], { text: string; style: string }> = {
  succeeded: { text: 'Completed', style: 'text-[hsl(152_55%_32%)]' },
  failed: { text: 'Failed', style: 'text-[hsl(var(--destructive))]' },
  verification_failed: { text: 'Verification Required', style: 'text-[hsl(35_85%_35%)]' },
};

export function IntegrationsPanel({ onClose, onNotice }: { onClose: () => void; onNotice: (message: string) => void }) {
  const [integrations, setIntegrations] = useState<{ telegram: TelegramStatus; google: GoogleStatus } | null>(null);
  const [tools, setTools] = useState<ToolInfo[]>([]);
  const [operations, setOperations] = useState<Operation[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const { armed, confirm } = useTwoStepConfirm();

  const load = useCallback(async () => {
    setError(null);
    try {
      const [nextIntegrations, nextTools, nextOperations] = await Promise.all([
        customFetch<{ telegram: TelegramStatus; google: GoogleStatus }>('/api/integrations'),
        customFetch<ToolInfo[]>('/api/tools'),
        customFetch<Operation[]>('/api/integrations/operations?limit=30'),
      ]);
      setIntegrations(nextIntegrations);
      setTools(nextTools);
      setOperations(nextOperations);
    } catch {
      setError('Could not load integrations. Is the Jarvis API running?');
    }
  }, []);

  useEffect(() => {
    void load();
    // Refresh when the user comes back from Google's sign-in tab.
    const onFocus = () => void load();
    window.addEventListener('focus', onFocus);
    return () => window.removeEventListener('focus', onFocus);
  }, [load]);

  const disconnectGoogle = async () => {
    setBusy(true);
    try {
      const result = await customFetch<{ revokedAtGoogle: boolean }>('/api/integrations/google/disconnect', { method: 'POST' });
      onNotice(result.revokedAtGoogle ? 'Google disconnected and access revoked.' : 'Google disconnected.');
      await load();
    } catch {
      onNotice('Could not disconnect Google. Please try again.');
    } finally {
      setBusy(false);
    }
  };

  const google = integrations?.google;
  const telegram = integrations?.telegram;
  const gState = googleState(google);
  const groups: Array<{ title: string; risk: ToolInfo['risk']; note: string }> = [
    { title: 'Runs automatically', risk: 'read_or_low_risk', note: 'Reading, searching and notifying you. No changes outside Jarvis.' },
    { title: 'Needs your approval', risk: 'needs_approval', note: 'Drafts, sheet changes, sending email, file changes. You see exactly what will happen first.' },
  ];

  return (
    <div
      className="fixed inset-0 z-40 flex justify-end bg-[hsl(218_28%_8%/0.5)] backdrop-blur-[2px]"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
      role="presentation"
    >
      <section
        className="flex h-full w-full max-w-[520px] flex-col border-l border-[hsl(var(--border)/0.8)] bg-[hsl(var(--background))] shadow-[-20px_0_60px_hsl(218_28%_8%_/_0.2)]"
        aria-label="Tools and integrations"
        data-testid="panel-integrations"
      >
        <header className="flex items-start justify-between border-b border-[hsl(var(--border)/0.75)] px-5 py-5 sm:px-7">
          <div>
            <div className="mb-2 flex items-center gap-2 font-mono text-[9px] uppercase tracking-[0.18em] text-[hsl(var(--muted-foreground))]">
              <Plug size={12} className="text-[hsl(var(--primary))]" />
              tools &amp; integrations
            </div>
            <h2 className="font-serif text-2xl font-bold tracking-[-0.04em]">What Jarvis can reach</h2>
            <p className="mt-1.5 max-w-[380px] text-[12px] leading-relaxed text-[hsl(var(--muted-foreground))]">
              Connected services, the tools Jarvis may use, and what it actually did - with verified results.
            </p>
          </div>
          <div className="flex items-center gap-1">
            <button type="button" onClick={() => void load()} className="rounded-full p-2 text-[hsl(var(--muted-foreground))] hover:bg-[hsl(var(--muted))]" aria-label="Refresh" data-testid="button-refresh-integrations">
              <RefreshCw size={15} />
            </button>
            <button type="button" onClick={onClose} className="rounded-full p-2 text-[hsl(var(--muted-foreground))] hover:bg-[hsl(var(--muted))]" aria-label="Close integrations panel" data-testid="button-close-integrations">
              <X size={17} />
            </button>
          </div>
        </header>

        <div className="min-h-0 flex-1 space-y-7 overflow-y-auto px-5 py-6 sm:px-7">
          <AvailabilityCard />
          {error && <p className="rounded-[12px] bg-[hsl(var(--destructive)/0.1)] px-3 py-2 text-[12px] text-[hsl(var(--destructive))]">{error}</p>}

          <div className="space-y-3">
            <h3 className="font-mono text-[9px] uppercase tracking-[0.2em] text-[hsl(var(--muted-foreground))]">connections</h3>

            <div className="rounded-[16px] border border-[hsl(var(--border))] p-4" data-testid="card-google">
              <div className="flex items-center justify-between gap-3">
                <div>
                  <p className="text-[14px] font-bold">Google (Gmail &amp; Sheets)</p>
                  <p className="mt-0.5 text-[11px] text-[hsl(var(--muted-foreground))]">
                    {gState === 'Connected' ? google?.accountEmail : gState === 'Not set up' ? google?.configurationProblem ?? 'Loading…' : 'Not connected'}
                  </p>
                </div>
                <StateBadge state={gState} />
              </div>
              {google?.lastError && gState !== 'Connected' && <p className="mt-2 text-[11px] text-[hsl(var(--muted-foreground))]">{google.lastError}</p>}
              {google?.configured && (
                <div className="mt-3 flex gap-2">
                  {gState !== 'Connected' ? (
                    <a
                      href="/api/integrations/google/connect"
                      target="_blank"
                      rel="noopener"
                      className="inline-flex items-center gap-1.5 rounded-full bg-[hsl(var(--primary))] px-3.5 py-2 text-[11px] font-bold text-[hsl(var(--primary-foreground))]"
                      data-testid="button-connect-google"
                    >
                      <Link2 size={13} /> {gState === 'Authentication Required' ? 'Reconnect Google' : 'Connect Google'}
                    </a>
                  ) : (
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => confirm('google', () => void disconnectGoogle())}
                      className={`inline-flex items-center gap-1.5 rounded-full border px-3.5 py-2 text-[11px] font-bold disabled:opacity-50 ${armed === 'google' ? 'border-[hsl(var(--destructive))] bg-[hsl(var(--destructive))] text-white' : 'border-[hsl(var(--border))] text-[hsl(var(--muted-foreground))] hover:bg-[hsl(var(--muted))]'}`}
                      data-testid="button-disconnect-google"
                    >
                      <Unplug size={13} /> {armed === 'google' ? 'Click again to disconnect' : 'Disconnect'}
                    </button>
                  )}
                </div>
              )}
            </div>

            <div className="rounded-[16px] border border-[hsl(var(--border))] p-4" data-testid="card-telegram">
              <div className="flex items-center justify-between gap-3">
                <div>
                  <p className="text-[14px] font-bold">Telegram</p>
                  <p className="mt-0.5 text-[11px] text-[hsl(var(--muted-foreground))]">
                    {telegram?.configured ? `@${telegram.botUsername ?? 'bot'} · ${telegram.handledMessages} handled · ${telegram.ignoredUpdates} ignored` : telegram ? telegram.reason : 'Loading…'}
                  </p>
                </div>
                <StateBadge state={telegramState(telegram)} />
              </div>
              {telegram?.configured && telegram.lastError && <p className="mt-2 text-[11px] text-[hsl(var(--muted-foreground))]">{telegram.lastError}</p>}
            </div>
          </div>

          <div className="space-y-3">
            <h3 className="font-mono text-[9px] uppercase tracking-[0.2em] text-[hsl(var(--muted-foreground))]">recent operations</h3>
            {operations.length === 0 ? (
              <p className="text-[12px] text-[hsl(var(--muted-foreground))]">No Gmail or Sheets operations yet.</p>
            ) : (
              <ul className="space-y-2" data-testid="list-operations">
                {operations.map((operation) => (
                  <li key={operation.id} className="rounded-[12px] border border-[hsl(var(--border)/0.7)] px-3 py-2.5">
                    <div className="flex items-center justify-between gap-2 text-[10px]">
                      <span className="font-mono uppercase tracking-[0.1em] text-[hsl(var(--muted-foreground))]">{operation.tool}</span>
                      <span className={`font-bold ${operationLabel[operation.status].style}`}>
                        {operationLabel[operation.status].text}{operation.verified ? ' · verified' : ''}
                      </span>
                    </div>
                    <p className="mt-1 text-[12px] leading-snug">{operation.summary}</p>
                    <p className="mt-0.5 text-[10px] text-[hsl(var(--muted-foreground))]">{new Date(operation.createdAt).toLocaleString()}</p>
                  </li>
                ))}
              </ul>
            )}
            <p className="text-[11px] text-[hsl(var(--muted-foreground))]">Pending approvals appear in the chat with Approve and Reject buttons (and on Telegram).</p>
          </div>

          <div className="space-y-4">
            <h3 className="font-mono text-[9px] uppercase tracking-[0.2em] text-[hsl(var(--muted-foreground))]">available tools</h3>
            {groups.map((group) => {
              const list = tools.filter((tool) => tool.risk === group.risk);
              if (!list.length) return null;
              return (
                <div key={group.risk}>
                  <p className="flex items-center gap-1.5 text-[12px] font-bold">
                    {group.risk === 'needs_approval' ? <ShieldCheck size={13} /> : <Wrench size={13} />} {group.title} ({list.length})
                  </p>
                  <p className="mb-2 text-[11px] text-[hsl(var(--muted-foreground))]">{group.note}</p>
                  <ul className="flex flex-wrap gap-1.5" data-testid={`list-tools-${group.risk}`}>
                    {list.map((tool) => (
                      <li key={tool.name} title={tool.description} className="rounded-full bg-[hsl(var(--muted))] px-2.5 py-1 font-mono text-[10px]">
                        {tool.name}
                      </li>
                    ))}
                  </ul>
                </div>
              );
            })}
          </div>
        </div>
      </section>
    </div>
  );
}
