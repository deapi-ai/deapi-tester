'use client';

import { useCallback, useEffect, useState } from 'react';
import { RefreshCw, Trash2 } from 'lucide-react';
import { WebhookRecord } from '@/lib/types';

// Webhook deliveries received at /api/webhooks/deapi (newest first).
export function WebhookEventsList() {
  const [events, setEvents] = useState<WebhookRecord[]>([]);
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [openId, setOpenId] = useState<string | null>(null);

  const load = useCallback(async () => {
    setIsLoading(true);
    setError(null);
    try {
      const res = await fetch('/api/webhooks', { cache: 'no-store' });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
      setEvents(data.events || []);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load webhook events');
    } finally {
      setIsLoading(false);
    }
  }, []);

  const clear = async () => {
    await fetch('/api/webhooks', { method: 'DELETE' });
    load();
  };

  useEffect(() => {
    load();
  }, [load]);

  return (
    <div className="space-y-2">
      <div className="flex items-center gap-2">
        <span className="text-xs text-[var(--muted)]">Received webhooks ({events.length})</span>
        <div className="flex-1" />
        <button type="button" onClick={load} className="p-1 text-[var(--muted)] hover:text-[var(--text-primary)]" title="Refresh">
          <RefreshCw className={`w-3 h-3 ${isLoading ? 'animate-spin' : ''}`} />
        </button>
        {events.length > 0 && (
          <button type="button" onClick={clear} className="p-1 text-[var(--muted)] hover:text-red-400" title="Clear">
            <Trash2 className="w-3 h-3" />
          </button>
        )}
      </div>
      <p className="text-[11px] text-[var(--text-faint)]">
        Endpoint: <span className="font-mono">/api/webhooks/deapi</span>. deAPI can only deliver to a public HTTPS
        URL, so expose it through a tunnel. Signatures are checked with the SDK&apos;s constructEvent against each
        profile&apos;s webhook secret.
      </p>
      {error && <p className="text-[11px] text-red-400 font-mono">{error}</p>}
      {events.length === 0 && !error && <p className="text-[11px] text-[var(--text-faint)]">None yet.</p>}
      <div className="max-h-64 overflow-auto divide-y divide-[var(--border-dim)]">
        {events.map((e) => (
          <div key={e.id} className="py-1">
            <button
              type="button"
              onClick={() => setOpenId(openId === e.id ? null : e.id)}
              className="w-full flex items-center gap-2 text-[11px] font-mono text-left"
            >
              <span className={e.verified ? 'text-green-400' : 'text-red-400'}>{e.verified ? '✓' : '✗'}</span>
              <span className="text-[var(--text-faint)]">{new Date(e.receivedAt).toLocaleTimeString()}</span>
              <span className="text-[var(--text-primary)]">{e.event ?? '(unparsed)'}</span>
              {e.status && <span className="text-[var(--muted)]">{e.status}</span>}
              {e.requestId && <span className="text-[var(--text-faint)] truncate">{e.requestId.slice(0, 8)}</span>}
              {e.profileName && <span className="ml-auto text-[var(--text-faint)]">{e.profileName}</span>}
            </button>
            {e.error && <p className="text-[10px] text-red-400 font-mono">{e.error}</p>}
            {openId === e.id && (
              <pre className="mt-1 text-[10px] font-mono text-[var(--text-secondary)] whitespace-pre-wrap max-h-40 overflow-auto bg-[var(--surface-inset)] rounded p-2">
                {JSON.stringify(e.payload, null, 2)}
              </pre>
            )}
          </div>
        ))}
      </div>
    </div>
  );
}
