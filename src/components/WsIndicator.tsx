'use client';

import { Wifi, WifiOff } from 'lucide-react';
import { useJobSocket } from './JobSocketContext';

// Realtime connection status (the deAPI SDK `Realtime` session, running on the
// tester server or in the page), shown at the top of the page next to the balance.
// Green = live (primary status source); yellow = connecting / reconnecting;
// red = configured but down (polling fallback active); muted = not configured.
export function WsIndicator() {
  const { isConnected, isEnabled, connectionState, realtime, runtime } = useJobSocket();
  const where = runtime === 'browser' ? 'browser SDK' : 'server SDK';

  const ind = (() => {
    if (!isEnabled) return { label: 'WS off', color: 'text-[var(--muted)]', live: false };
    if (isConnected) return { label: `WS live (${where})`, color: 'text-green-400', live: true };
    if (connectionState === 'connecting' || connectionState === 'initialized') {
      return { label: 'WS connecting', color: 'text-yellow-500', live: false };
    }
    if (connectionState === 'reconnecting') {
      return { label: 'WS reconnecting', color: 'text-yellow-500', live: false };
    }
    return { label: 'WS down', color: 'text-red-400', live: false };
  })();

  const title = (() => {
    if (!isEnabled) {
      const reason = realtime?.message ? `${realtime.message}. ` : '';
      return `${reason}Using polling only. Enable WebSocket for the profile in Settings (the SDK discovers the connection settings from the API key).`;
    }
    if (connectionState === 'unavailable') {
      return 'Lost the /api/events stream to the tester server; polling is active until it comes back.';
    }
    const lines = [
      runtime === 'browser'
        ? 'Realtime via the deAPI SDK running in this page (browser WebSocket); polling runs as a fallback.'
        : 'Realtime via the deAPI SDK on the tester server (relayed over /api/events); polling runs as a fallback.',
      `State: ${connectionState}`,
    ];
    if (realtime?.message && !isConnected) {
      const codes = [
        realtime.errorName,
        realtime.closeCode !== undefined ? `close code ${realtime.closeCode}` : '',
        realtime.statusCode !== undefined ? `HTTP ${realtime.statusCode}` : '',
      ].filter(Boolean);
      lines.push(`${realtime.message}${codes.length ? ` (${codes.join(', ')})` : ''}`);
      if (connectionState === 'error' && realtime.retryInMs) {
        lines.push(`Retrying in ${Math.round(realtime.retryInMs / 1000)} s.`);
      }
    }
    return lines.join('\n');
  })();

  return (
    <span className={`flex items-center gap-1 text-sm ${ind.color}`} title={title}>
      {ind.live ? <Wifi className="w-4 h-4" /> : <WifiOff className="w-4 h-4" />}
      {ind.label}
    </span>
  );
}
