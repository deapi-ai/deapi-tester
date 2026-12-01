'use client';

import { ApiTransport, SdkRuntime } from '@/lib/types';

interface SdkSettingsValue {
  apiTransport: ApiTransport;
  sdkFillModelDefaults: boolean;
  sdkRuntime: SdkRuntime;
}

interface SdkSettingsProps extends SdkSettingsValue {
  onChange: (next: SdkSettingsValue) => void;
}

function Choice<T extends string>({
  value,
  current,
  label,
  onPick,
}: {
  value: T;
  current: T;
  label: string;
  onPick: (value: T) => void;
}) {
  return (
    <button
      type="button"
      onClick={() => onPick(value)}
      className={`px-3 py-1.5 text-xs rounded font-mono transition-colors ${
        current === value
          ? 'bg-blue-600 text-white'
          : 'bg-[var(--hover)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
      }`}
    >
      {label}
    </button>
  );
}

// Global SDK settings (saved with the other global settings): where the SDK
// runs, how requests are sent, and model-default filling.
export function SdkSettings({ apiTransport, sdkFillModelDefaults, sdkRuntime, onChange }: SdkSettingsProps) {
  const value = { apiTransport, sdkFillModelDefaults, sdkRuntime };
  return (
    <div className="space-y-3">
      <div className="space-y-2">
        <label className="block text-xs text-[var(--muted)]">SDK runs on</label>
        <div className="flex gap-2">
          <Choice value="server" current={sdkRuntime} label="Server" onPick={(v) => onChange({ ...value, sdkRuntime: v })} />
          <Choice value="browser" current={sdkRuntime} label="Browser" onPick={(v) => onChange({ ...value, sdkRuntime: v })} />
        </div>
        <p className="text-[11px] text-[var(--text-faint)]">
          {sdkRuntime === 'server'
            ? 'The tester’s Next.js server runs @deapi/sdk; the API token never reaches the page.'
            : '@deapi/sdk runs in this page (dangerouslyAllowBrowser) and calls deAPI and its realtime socket directly (Download uses the in-page client.download; previews still stream through /api/result). The page fetches the active profile’s token from /api/browser-credentials (local requests only) and keeps it in memory — anyone with DevTools on this machine can see it. History, inspector and errors look the same; jobs show an “SDK in browser” badge.'}
        </p>
      </div>

      <div className="space-y-2">
        <label className="block text-xs text-[var(--muted)]">API transport</label>
        <div className="flex gap-2">
          <Choice value="sdk" current={apiTransport} label="SDK methods" onPick={(v) => onChange({ ...value, apiTransport: v })} />
          <Choice value="raw" current={apiTransport} label="Raw HTTP" onPick={(v) => onChange({ ...value, apiTransport: v })} />
        </div>
        <p className="text-[11px] text-[var(--text-faint)]">
          {apiTransport === 'sdk'
            ? 'Each endpoint is sent through its typed @deapi/sdk method (client.images.generate, ...): SDK validation, typed errors and model defaults apply.'
            : 'Every endpoint is sent as-is through the SDK’s raw client.request() (client.http.request for a multipart body): exactly the form values.'}
        </p>
        <label
          className={`flex items-center gap-2 text-xs ${
            apiTransport === 'sdk' ? 'text-[var(--text-secondary)]' : 'text-[var(--text-faint)]'
          }`}
        >
          <input
            type="checkbox"
            checked={sdkFillModelDefaults}
            disabled={apiTransport !== 'sdk'}
            onChange={(e) => onChange({ ...value, sdkFillModelDefaults: e.target.checked })}
          />
          SDK: fill model defaults
        </label>
        <p className="text-[11px] text-[var(--text-faint)]">
          Unset width / height / steps / ... are taken from the model card by the SDK. The request
          inspector shows the body actually sent and which fields the SDK added.
        </p>
      </div>
    </div>
  );
}
