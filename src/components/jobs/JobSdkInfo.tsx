'use client';

import { SdkCallInfo } from '@/lib/types';

// How a job's request went through the deAPI SDK: transport, the method that
// was called, the SDK's error (typed class, code, validation errors; or a
// local validation error with no request made), what the SDK changed in the
// body, and any requests it made on the side.
export function JobSdkInfo({ sdk }: { sdk: SdkCallInfo }) {
  const error = sdk.error;
  return (
    <div className="bg-[var(--surface-inset)] border border-[var(--border-dim)] rounded p-2 space-y-1">
      <div className="flex items-center gap-2 flex-wrap">
        <span className="text-[10px] text-[var(--muted)] uppercase tracking-wide">SDK</span>
        <span
          className={`text-[9px] px-1.5 py-0.5 rounded font-mono ${
            sdk.transport === 'sdk' ? 'bg-blue-500/15 text-blue-300' : 'bg-[var(--hover)] text-[var(--muted)]'
          }`}
        >
          {sdk.transport}
        </span>
        {sdk.runtime === 'browser' && (
          <span
            className="text-[9px] px-1.5 py-0.5 rounded font-mono bg-purple-500/15 text-purple-300"
            title="The SDK ran in the page (Settings → SDK runs on: Browser)"
          >
            SDK in browser
          </span>
        )}
        <span className="text-[10px] font-mono text-[var(--text-primary)]">{sdk.method}</span>
        {sdk.rawReason && <span className="text-[10px] text-[var(--text-faint)]">{sdk.rawReason}</span>}
        {sdk.transport === 'sdk' && (
          <span className="text-[10px] text-[var(--text-faint)]">
            fillModelDefaults: {sdk.fillModelDefaults ? 'on' : 'off'}
          </span>
        )}
      </div>

      {error && (
        <div className="text-[10px] font-mono">
          <span className={error.local ? 'text-amber-300' : 'text-red-400'}>
            {error.className}
            {error.code && ` (${error.code})`}
            {error.statusCode !== undefined && ` HTTP ${error.statusCode}`}
          </span>
          {error.local && (
            <span className="ml-2 text-amber-300">rejected by the SDK before sending: no HTTP request was made</span>
          )}
          <div className="text-[var(--text-secondary)] whitespace-pre-wrap">{error.message}</div>
          {error.errors && (
            <ul className="mt-0.5 text-[var(--text-secondary)]">
              {Object.entries(error.errors).map(([field, messages]) => (
                <li key={field}>
                  <span className="text-[var(--muted)]">{field}:</span> {messages.join('; ')}
                </li>
              ))}
            </ul>
          )}
        </div>
      )}

      {sdk.addedFields && sdk.addedFields.length > 0 && (
        <div className="text-[10px] font-mono text-[var(--text-secondary)]">
          <span className="text-[var(--muted)]">added by SDK:</span> {sdk.addedFields.join(', ')}
        </div>
      )}
      {sdk.droppedFields && sdk.droppedFields.length > 0 && (
        <div className="text-[10px] font-mono text-[var(--text-secondary)]">
          <span className="text-[var(--muted)]">form fields not sent by SDK:</span> {sdk.droppedFields.join(', ')}
        </div>
      )}
      {sdk.extraRequests && sdk.extraRequests.length > 0 && (
        <div className="text-[10px] font-mono text-[var(--text-faint)]">
          <span className="text-[var(--muted)]">also requested:</span>{' '}
          {sdk.extraRequests.map((r) => `${r.method} ${r.url}${r.status !== undefined ? ` → ${r.status}` : ''}`).join(' · ')}
        </div>
      )}
    </div>
  );
}
