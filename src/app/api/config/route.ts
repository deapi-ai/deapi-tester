import { NextResponse } from 'next/server';
import {
  loadFullConfig,
  saveFullConfig,
  setActiveProfile,
  addProfile,
  updateProfile,
  duplicateProfile,
  deleteProfile,
} from '@/lib/config';
import { maskSecret } from '@/lib/sdk-traffic';
import { AppConfigFull, ConfigProfile } from '@/lib/types';

// Mask a secret for the response (`***` + last 4 of a long value only).
const maskToken = maskSecret;

type MaskedProfile = ConfigProfile & { hasToken: boolean; hasWebhookSecret: boolean; hasClientId: boolean };

// Mask the secrets (API token, webhook secret) of one profile
function maskProfile(p: ConfigProfile): MaskedProfile {
  return {
    ...p,
    apiToken: maskToken(p.apiToken),
    hasToken: !!p.apiToken,
    webhookSecret: maskToken(p.webhookSecret ?? ''),
    hasWebhookSecret: !!p.webhookSecret,
    // The realtime Client ID stays server-side (realtime hub); the browser
    // only sees that one is set.
    wsClientId: maskToken(p.wsClientId ?? ''),
    hasClientId: !!p.wsClientId,
  };
}

// Mask all secrets in profiles
function maskProfiles(profiles: ConfigProfile[]): MaskedProfile[] {
  return profiles.map(maskProfile);
}

// GET /api/config - Load current configuration with all profiles
export async function GET() {
  try {
    const config = loadFullConfig();

    // Mask tokens
    const maskedConfig = {
      ...config,
      profiles: maskProfiles(config.profiles),
    };

    return NextResponse.json(maskedConfig);
  } catch (error) {
    console.error('[deapi-tester] GET /api/config error:', error);
    return NextResponse.json(
      { error: 'Failed to load configuration' },
      { status: 500 }
    );
  }
}

// PUT /api/config - Update configuration or perform profile operations
export async function PUT(request: Request) {
  try {
    const body = await request.json();

    // Profile operations
    if (body.action) {
      switch (body.action) {
        case 'setActiveProfile': {
          if (!body.profileId || typeof body.profileId !== 'string') {
            return NextResponse.json(
              { error: 'profileId is required' },
              { status: 400 }
            );
          }
          const config = setActiveProfile(body.profileId);
          return NextResponse.json({
            ...config,
            profiles: maskProfiles(config.profiles),
          });
        }

        case 'addProfile': {
          if (!body.profile || typeof body.profile !== 'object') {
            return NextResponse.json(
              { error: 'profile object is required' },
              { status: 400 }
            );
          }
          const { name, apiUrl, apiToken, oaiUrl } = body.profile;
          if (!name || typeof name !== 'string') {
            return NextResponse.json(
              { error: 'profile.name is required' },
              { status: 400 }
            );
          }
          const newProfile = addProfile({
            name,
            apiUrl: apiUrl || 'https://api.deapi.ai/api/v2',
            apiToken: apiToken || '',
            ...(typeof oaiUrl === 'string' ? { oaiUrl: oaiUrl.trim() } : {}),
          });
          const config = loadFullConfig();
          return NextResponse.json({
            profile: maskProfile(newProfile),
            config: {
              ...config,
              profiles: maskProfiles(config.profiles),
            },
          });
        }

        case 'updateProfile': {
          if (!body.profileId || typeof body.profileId !== 'string') {
            return NextResponse.json(
              { error: 'profileId is required' },
              { status: 400 }
            );
          }
          if (!body.updates || typeof body.updates !== 'object') {
            return NextResponse.json(
              { error: 'updates object is required' },
              { status: 400 }
            );
          }
          // A masked value echoed back ("***abcd") must never overwrite the real one.
          for (const field of ['webhookSecret', 'wsClientId', 'apiToken']) {
            const value = body.updates[field];
            if (typeof value === 'string' && value.startsWith('***')) delete body.updates[field];
          }
          const updated = updateProfile(body.profileId, body.updates);
          const config = loadFullConfig();
          return NextResponse.json({
            profile: maskProfile(updated),
            config: {
              ...config,
              profiles: maskProfiles(config.profiles),
            },
          });
        }

        case 'duplicateProfile': {
          if (!body.profileId || typeof body.profileId !== 'string') {
            return NextResponse.json(
              { error: 'profileId is required' },
              { status: 400 }
            );
          }
          const newProfile = duplicateProfile(body.profileId);
          const config = loadFullConfig();
          return NextResponse.json({
            profile: maskProfile(newProfile),
            config: {
              ...config,
              profiles: maskProfiles(config.profiles),
            },
          });
        }

        case 'deleteProfile': {
          if (!body.profileId || typeof body.profileId !== 'string') {
            return NextResponse.json(
              { error: 'profileId is required' },
              { status: 400 }
            );
          }
          const config = deleteProfile(body.profileId);
          return NextResponse.json({
            ...config,
            profiles: maskProfiles(config.profiles),
          });
        }

        default:
          return NextResponse.json(
            { error: `Unknown action: ${body.action}` },
            { status: 400 }
          );
      }
    }

    // Regular config update (global settings)
    const config = loadFullConfig();

    // Update global settings
    if (body.outputDir !== undefined) {
      if (typeof body.outputDir !== 'string') {
        return NextResponse.json(
          { error: 'outputDir must be a string' },
          { status: 400 }
        );
      }
      config.outputDir = body.outputDir;
    }

    if (body.pollingIntervalMs !== undefined) {
      if (typeof body.pollingIntervalMs !== 'number') {
        return NextResponse.json(
          { error: 'pollingIntervalMs must be a number' },
          { status: 400 }
        );
      }
      config.pollingIntervalMs = body.pollingIntervalMs;
    }

    if (body.maxPollingAttempts !== undefined) {
      if (typeof body.maxPollingAttempts !== 'number') {
        return NextResponse.json(
          { error: 'maxPollingAttempts must be a number' },
          { status: 400 }
        );
      }
      config.maxPollingAttempts = body.maxPollingAttempts;
    }

    if (body.apiTransport !== undefined) {
      if (body.apiTransport !== 'sdk' && body.apiTransport !== 'raw') {
        return NextResponse.json(
          { error: "apiTransport must be 'sdk' or 'raw'" },
          { status: 400 }
        );
      }
      config.apiTransport = body.apiTransport;
    }

    if (body.sdkRuntime !== undefined) {
      if (body.sdkRuntime !== 'server' && body.sdkRuntime !== 'browser') {
        return NextResponse.json(
          { error: "sdkRuntime must be 'server' or 'browser'" },
          { status: 400 }
        );
      }
      config.sdkRuntime = body.sdkRuntime;
    }

    if (body.sdkFillModelDefaults !== undefined) {
      if (typeof body.sdkFillModelDefaults !== 'boolean') {
        return NextResponse.json(
          { error: 'sdkFillModelDefaults must be a boolean' },
          { status: 400 }
        );
      }
      config.sdkFillModelDefaults = body.sdkFillModelDefaults;
    }

    if (body.fallbackPollIntervalMs !== undefined) {
      if (typeof body.fallbackPollIntervalMs !== 'number') {
        return NextResponse.json(
          { error: 'fallbackPollIntervalMs must be a number' },
          { status: 400 }
        );
      }
      // Guard against a runaway-fast poll; floor at 1s.
      config.fallbackPollIntervalMs = Math.max(1000, body.fallbackPollIntervalMs);
    }

    // Backward compatibility: if apiUrl/apiToken sent, update active profile
    const activeProfile = config.profiles.find(p => p.id === config.activeProfileId);
    if (activeProfile) {
      if (body.apiUrl !== undefined) {
        if (typeof body.apiUrl !== 'string') {
          return NextResponse.json(
            { error: 'apiUrl must be a string' },
            { status: 400 }
          );
        }
        activeProfile.apiUrl = body.apiUrl;
      }

      if (body.apiToken !== undefined) {
        if (typeof body.apiToken !== 'string') {
          return NextResponse.json(
            { error: 'apiToken must be a string' },
            { status: 400 }
          );
        }
        activeProfile.apiToken = body.apiToken;
      }
    }

    const newConfig = saveFullConfig(config);

    return NextResponse.json({
      ...newConfig,
      profiles: maskProfiles(newConfig.profiles),
    });
  } catch (error) {
    console.error('[deapi-tester] PUT /api/config error:', error);
    const message = error instanceof Error ? error.message : 'Failed to save configuration';
    return NextResponse.json(
      { error: message },
      { status: 500 }
    );
  }
}
