'use client';

import { ApiTransport } from '@/lib/types';

interface SdkSettingsProps {
  apiTransport: ApiTransport;
  sdkFillModelDefaults: boolean;
  onChange: (next: { apiTransport: ApiTransport; sdkFillModelDefaults: boolean }) => void;
}

// Global "API transport" settings (saved with the other global settings).
export function SdkSettings({ apiTransport, sdkFillModelDefaults, onChange }: SdkSettingsProps) {
  return (
    <div className="space-y-2">
      <label className="block text-xs text-[var(--muted)]">API transport</label>
      <div className="flex gap-2">
        {(['sdk', 'raw'] as const).map((value) => (
          <button
            key={value}
            type="button"
            onClick={() => onChange({ apiTransport: value, sdkFillModelDefaults })}
            className={`px-3 py-1.5 text-xs rounded font-mono transition-colors ${
              apiTransport === value
                ? 'bg-blue-600 text-white'
                : 'bg-[var(--hover)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
            }`}
          >
            {value === 'sdk' ? 'SDK methods' : 'Raw HTTP'}
          </button>
        ))}
      </div>
      <p className="text-[11px] text-[var(--text-faint)]">
        {apiTransport === 'sdk'
          ? 'Each endpoint is sent through its typed @deapi/sdk method (client.images.generate, ...): SDK validation, typed errors and model defaults apply.'
          : 'Every endpoint is sent as-is through the SDK’s low-level client.http.request (exactly the form values).'}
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
          onChange={(e) => onChange({ apiTransport, sdkFillModelDefaults: e.target.checked })}
        />
        SDK: fill model defaults
      </label>
      <p className="text-[11px] text-[var(--text-faint)]">
        Unset width / height / steps / ... are taken from the model card by the SDK. The request
        inspector shows the body actually sent and which fields the SDK added.
      </p>
    </div>
  );
}
