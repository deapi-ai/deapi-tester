'use client';

import { useCallback, useEffect, useState } from 'react';
import { Loader2, RefreshCw } from 'lucide-react';
import { apiFetch } from '@/lib/browser-sdk';
import type { DiscoveredRealtime } from '@/lib/websocket-discovery';

interface RealtimeDiscoveryProps {
  profileId: string;
  // The profile's override fields, to say which discovered value is overridden.
  overrides: { clientId: boolean; appKey: boolean; host: boolean; authUrl: boolean };
}

// Read-only view of the realtime settings the SDK discovers for a profile's API
// key (client.websocketConfig() = GET /websocket). The profile's WebSocket
// fields below it are optional overrides.
export function RealtimeDiscovery({ profileId, overrides }: RealtimeDiscoveryProps) {
  const [data, setData] = useState<DiscoveredRealtime | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await apiFetch(`/api/websocket-config?profileId=${encodeURIComponent(profileId)}`, { cache: 'no-store' });
      const body = (await res.json()) as { discovered?: DiscoveredRealtime; error?: string };
      if (!res.ok || !body.discovered) throw new Error(body.error || `HTTP ${res.status}`);
      setData(body.discovered);
    } catch (err) {
      setData(null);
      setError(err instanceof Error ? err.message : 'Discovery failed');
    } finally {
      setLoading(false);
    }
  }, [profileId]);

  useEffect(() => {
    void load();
  }, [load]);

  const row = (label: string, value: string, overridden = false, tag = 'overridden') => (
    <div className="contents">
      <span className="text-[var(--muted)]">{label}</span>
      <span className="break-all">
        <span className={`font-mono ${overridden ? 'line-through text-[var(--text-faint)]' : 'text-[var(--text-secondary)]'}`}>
          {value}
        </span>
        {overridden && <span className="ml-1 text-[10px] text-amber-400">({tag})</span>}
      </span>
    </div>
  );

  return (
    <div className="rounded bg-[var(--surface-inset)] p-2 space-y-1.5">
      <div className="flex items-center justify-between">
        <span className="text-[10px] text-[var(--muted)]">Discovered by the SDK (GET /websocket)</span>
        <button
          type="button"
          onClick={() => void load()}
          disabled={loading}
          className="p-1 hover:bg-[var(--surface-2)] rounded"
          title="Discover again"
        >
          {loading ? <Loader2 className="w-3 h-3 animate-spin" /> : <RefreshCw className="w-3 h-3" />}
        </button>
      </div>
      {error && <p className="text-[11px] text-red-400">Discovery failed: {error}</p>}
      {data && (
        <div className="grid grid-cols-[auto,1fr] gap-x-3 gap-y-0.5 text-[11px]">
          {row('Client ID', data.clientId, overrides.clientId)}
          {row('Channel', data.channel)}
          {row('Server', `${data.host}:${data.port} (${data.tls ? 'TLS' : 'no TLS'})`, overrides.host)}
          {row('App key', data.appKey, overrides.appKey)}
          {row(
            'Auth',
            data.authEndpoint ?? '(none announced)',
            overrides.authUrl || data.authEndpointIgnored,
            overrides.authUrl ? 'overridden' : 'ignored by the SDK'
          )}
          {data.authEndpointIgnored && !overrides.authUrl && (
            <>
              <span />
              <span className="text-[10px] text-amber-400">
                Not on the API&apos;s origin, so the SDK ignores it and authorizes at{' '}
                <span className="font-mono">{data.authEndpointUsed}</span>
              </span>
            </>
          )}
        </div>
      )}
      <p className="text-[10px] text-[var(--text-faint)]">
        Use discovered settings: leave the fields below empty. A value you set there overrides the discovered one.
      </p>
    </div>
  );
}
