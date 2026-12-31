import { useEffect, useState } from 'react';
import { Activity, RefreshCw } from 'lucide-react';
import { customFetch } from '../../../../lib/api-client-react/src/custom-fetch';

type Availability = {
  checkedAt: string;
  apiUptimeSeconds: number;
  telegram: {
    state: 'not_configured' | 'starting' | 'available' | 'delayed' | 'stopped' | 'error';
    lastPollAt: string | null;
    startedAt: string | null;
    message: string | null;
  };
};

const labels: Record<Availability['telegram']['state'], string> = {
  not_configured: 'Not set up', starting: 'Starting', available: 'Available',
  delayed: 'Polling delayed', stopped: 'Stopped', error: 'Connection error',
};

function age(value: string | null, now: number): string {
  if (!value) return 'No successful poll yet';
  const elapsed = Math.max(0, Math.floor((now - Date.parse(value)) / 1000));
  if (!Number.isFinite(elapsed)) return 'Poll time unavailable';
  if (elapsed < 60) return `${elapsed}s ago`;
  if (elapsed < 3600) return `${Math.floor(elapsed / 60)}m ago`;
  return `${Math.floor(elapsed / 3600)}h ago`;
}

function uptime(seconds: number): string {
  const minutes = Math.floor(seconds / 60);
  const hours = Math.floor(minutes / 60);
  return hours ? `${hours}h ${minutes % 60}m` : `${minutes}m`;
}

export function AvailabilityCard() {
  const [data, setData] = useState<Availability | null>(null);
  const [unreachable, setUnreachable] = useState(false);
  const [refresh, setRefresh] = useState(0);

  useEffect(() => {
    let active = true;
    let pending = false;
    const load = async () => {
      if (pending || document.visibilityState === 'hidden') return;
      pending = true;
      try {
        const next = await customFetch<Availability>('/api/availability');
        if (active) { setData(next); setUnreachable(false); }
      } catch {
        if (active) setUnreachable(true);
      } finally { pending = false; }
    };
    void load();
    const timer = window.setInterval(() => void load(), 15000);
    const onVisible = () => { if (document.visibilityState === 'visible') void load(); };
    document.addEventListener('visibilitychange', onVisible);
    return () => { active = false; window.clearInterval(timer); document.removeEventListener('visibilitychange', onVisible); };
  }, [refresh]);

  return (
    <section className="space-y-3 rounded-[16px] border border-[hsl(var(--border))] p-4" aria-label="Local availability">
      <div className="flex items-center justify-between gap-2">
        <h3 className="flex items-center gap-2 text-sm font-bold"><Activity size={16} className="text-[hsl(var(--primary))]" /> Local availability</h3>
        <button type="button" onClick={() => setRefresh((value) => value + 1)} aria-label="Refresh availability" className="rounded-full p-2 hover:bg-[hsl(var(--muted))]"><RefreshCw size={14} /></button>
      </div>
      <p role="status" className="text-xs">API · {unreachable ? 'Unavailable' : data ? `Reachable · up ${uptime(data.apiUptimeSeconds)}` : 'Checking'}</p>
      <p className="text-xs">Telegram · {unreachable ? 'Unknown' : data ? labels[data.telegram.state] : 'Checking'}</p>
      {data && !unreachable && <p className="text-xs text-[hsl(var(--muted-foreground))]">Last successful poll · {age(data.telegram.lastPollAt, Date.parse(data.checkedAt))}</p>}
      {data?.telegram.message && !unreachable && <p className="text-xs text-[hsl(var(--muted-foreground))]">{data.telegram.message}</p>}
      <p className="text-xs text-[hsl(var(--muted-foreground))]">Telegram requires this PC and the Jarvis API to stay awake and connected. Status refreshes every 15 seconds while this panel is visible.</p>
    </section>
  );
}
