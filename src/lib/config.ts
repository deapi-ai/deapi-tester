import * as fs from 'fs';
import * as path from 'path';
import { AppConfig, AppConfigFull, ConfigProfile } from './types';
import { invalidateDeapiClients } from './deapi-sdk';

const CONFIG_PATH = path.join(process.cwd(), 'data', 'config.json');

// Generate unique ID for profiles
function generateProfileId(): string {
  return Date.now().toString(36) + Math.random().toString(36).substr(2, 9);
}

// The production API and its OpenAI-compatible twin. A profile on the
// production API without an `oaiUrl` (saved before the field existed) gets the
// production one; any other environment sets its own in Settings.
const PRODUCTION_API_URL = 'https://api.deapi.ai/api/v2';
const PRODUCTION_OAI_URL = 'https://oai.deapi.ai/v1';

function defaultOaiUrl(apiUrl: string): string {
  return apiUrl.trim().replace(/\/+$/, '') === PRODUCTION_API_URL ? PRODUCTION_OAI_URL : '';
}

// Backfill the WebSocket fields with "not set". They are optional overrides:
// the SDK discovers the realtime settings from GET /websocket, and only the
// values a profile sets win over discovery (lib/realtime-config.ts). Port / TLS
// only apply together with a host.
function normalizeProfile(profile: ConfigProfile): ConfigProfile {
  return {
    ...profile,
    wsEnabled: profile.wsEnabled ?? true,
    wsKey: profile.wsKey ?? '',
    wsHost: profile.wsHost ?? '',
    wsPort: profile.wsPort ?? 443,
    wsForceTLS: profile.wsForceTLS ?? true,
    wsCluster: profile.wsCluster ?? 'mt1',
    wsClientId: profile.wsClientId ?? '',
    wsAuthUrl: profile.wsAuthUrl ?? '',
    oaiUrl: profile.oaiUrl ?? defaultOaiUrl(profile.apiUrl),
  };
}

// Default profile
const DEFAULT_PROFILE: ConfigProfile = {
  id: 'default',
  name: 'Production',
  apiUrl: PRODUCTION_API_URL,
  apiToken: '',
  oaiUrl: PRODUCTION_OAI_URL,
};

// Default full configuration
const DEFAULT_CONFIG_FULL: AppConfigFull = {
  activeProfileId: 'default',
  profiles: [DEFAULT_PROFILE],
  outputDir: './output',
  pollingIntervalMs: 2000,
  maxPollingAttempts: 120,
  fallbackPollIntervalMs: 10000,
  apiTransport: 'sdk',
  sdkFillModelDefaults: true,
  sdkRuntime: 'server',
};

// Check if config is old format (flat) or new format (with profiles)
interface OldConfig {
  apiUrl?: string;
  apiToken?: string;
  outputDir?: string;
  pollingIntervalMs?: number;
  maxPollingAttempts?: number;
}

function isOldFormat(config: unknown): config is OldConfig {
  return typeof config === 'object' && config !== null && !('profiles' in config);
}

// Migrate old config to new format
function migrateOldConfig(oldConfig: OldConfig): AppConfigFull {
  const profile: ConfigProfile = {
    id: 'default',
    name: 'Production',
    apiUrl: oldConfig.apiUrl || DEFAULT_PROFILE.apiUrl,
    apiToken: oldConfig.apiToken || '',
  };

  return {
    activeProfileId: 'default',
    profiles: [profile],
    outputDir: oldConfig.outputDir || DEFAULT_CONFIG_FULL.outputDir,
    pollingIntervalMs: oldConfig.pollingIntervalMs || DEFAULT_CONFIG_FULL.pollingIntervalMs,
    maxPollingAttempts: oldConfig.maxPollingAttempts || DEFAULT_CONFIG_FULL.maxPollingAttempts,
    fallbackPollIntervalMs: DEFAULT_CONFIG_FULL.fallbackPollIntervalMs,
    apiTransport: DEFAULT_CONFIG_FULL.apiTransport,
    sdkFillModelDefaults: DEFAULT_CONFIG_FULL.sdkFillModelDefaults,
    sdkRuntime: DEFAULT_CONFIG_FULL.sdkRuntime,
  };
}

// Load full configuration with all profiles
export function loadFullConfig(): AppConfigFull {
  try {
    let config: AppConfigFull = { ...DEFAULT_CONFIG_FULL, profiles: [...DEFAULT_CONFIG_FULL.profiles] };

    if (fs.existsSync(CONFIG_PATH)) {
      const content = fs.readFileSync(CONFIG_PATH, 'utf-8');
      const fileConfig = JSON.parse(content);

      // Migrate old format if needed
      if (isOldFormat(fileConfig)) {
        config = migrateOldConfig(fileConfig);
        // Save migrated config
        saveFullConfig(config);
      } else {
        config = { ...DEFAULT_CONFIG_FULL, ...fileConfig };
      }
    }

    // Backfill the (optional) WebSocket override fields for every profile.
    config.profiles = config.profiles.map(normalizeProfile);

    // Environment variables override the active profile, in memory only
    // (saveFullConfig never writes them to the file).
    if (config.profiles.length > 0) {
      const activeProfile = config.profiles.find(p => p.id === config.activeProfileId);
      const env = envOverrides();
      if (activeProfile) {
        if (env.apiToken) activeProfile.apiToken = env.apiToken;
        if (env.apiUrl) activeProfile.apiUrl = env.apiUrl;
      }
    }

    if (process.env.DEAPI_OUTPUT_DIR) {
      config.outputDir = process.env.DEAPI_OUTPUT_DIR;
    }
    if (process.env.DEAPI_POLLING_INTERVAL_MS) {
      config.pollingIntervalMs = parseInt(process.env.DEAPI_POLLING_INTERVAL_MS, 10);
    }
    if (process.env.DEAPI_MAX_POLLING_ATTEMPTS) {
      config.maxPollingAttempts = parseInt(process.env.DEAPI_MAX_POLLING_ATTEMPTS, 10);
    }
    if (process.env.DEAPI_FALLBACK_POLLING_INTERVAL_MS) {
      config.fallbackPollIntervalMs = parseInt(process.env.DEAPI_FALLBACK_POLLING_INTERVAL_MS, 10);
    }

    return config;
  } catch (error) {
    console.error('[deapi-tester] Error loading config:', error);
    return { ...DEFAULT_CONFIG_FULL, profiles: [...DEFAULT_CONFIG_FULL.profiles] };
  }
}

// Load flat config (for backward compatibility)
// Returns active profile merged with global settings
export function loadConfig(): AppConfig {
  const fullConfig = loadFullConfig();
  const activeProfile = fullConfig.profiles.find(p => p.id === fullConfig.activeProfileId)
    || fullConfig.profiles[0]
    || DEFAULT_PROFILE;

  return {
    apiUrl: activeProfile.apiUrl,
    apiToken: activeProfile.apiToken,
    oaiUrl: activeProfile.oaiUrl ?? defaultOaiUrl(activeProfile.apiUrl),
    outputDir: fullConfig.outputDir,
    pollingIntervalMs: fullConfig.pollingIntervalMs,
    maxPollingAttempts: fullConfig.maxPollingAttempts,
    apiTransport: fullConfig.apiTransport === 'raw' ? 'raw' : 'sdk',
    sdkFillModelDefaults: fullConfig.sdkFillModelDefaults !== false,
    sdkRuntime: fullConfig.sdkRuntime === 'browser' ? 'browser' : 'server',
  };
}

// DEAPI_API_TOKEN / DEAPI_API_URL: they override the active profile when the
// config is loaded and are never saved.
export interface EnvOverrides {
  apiToken?: string;
  apiUrl?: string;
}

function envOverrides(): EnvOverrides {
  const token = process.env.DEAPI_API_TOKEN;
  return {
    apiToken: token && token !== 'your_token_here' ? token : undefined,
    apiUrl: process.env.DEAPI_API_URL || undefined,
  };
}

// The profiles as stored in the file (no environment overrides).
function storedProfiles(): ConfigProfile[] {
  try {
    if (!fs.existsSync(CONFIG_PATH)) return [];
    const stored = JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf-8')) as { profiles?: unknown };
    return Array.isArray(stored.profiles) ? (stored.profiles as ConfigProfile[]) : [];
  } catch {
    return [];
  }
}

// The config as it may be written: a value that came from the environment is
// put back to what the file has for that profile (a profile that is not in
// the file yet, e.g. a copy of the active one, gets no token). Checked for
// every profile, since the overridden one need not be active any more (a
// profile switch). A value a user enters that equals the environment's is
// therefore not saved either; the environment wins for it anyway.
export function withoutEnvOverrides(
  config: AppConfigFull,
  stored: ConfigProfile[],
  env: EnvOverrides
): AppConfigFull {
  if (!env.apiToken && !env.apiUrl) return config;
  const byId = new Map(stored.map((p) => [p.id, p]));
  return {
    ...config,
    profiles: config.profiles.map((profile) => {
      const inFile = byId.get(profile.id);
      const out = { ...profile };
      if (env.apiToken && profile.apiToken === env.apiToken) out.apiToken = inFile?.apiToken ?? '';
      if (env.apiUrl && profile.apiUrl === env.apiUrl && inFile) out.apiUrl = inFile.apiUrl;
      return out;
    }),
  };
}

// Save full configuration (never the DEAPI_API_TOKEN / DEAPI_API_URL values)
export function saveFullConfig(config: AppConfigFull): AppConfigFull {
  try {
    // Ensure data directory exists
    const dataDir = path.dirname(CONFIG_PATH);
    if (!fs.existsSync(dataDir)) {
      fs.mkdirSync(dataDir, { recursive: true });
    }

    // Write atomically
    const tempPath = CONFIG_PATH + '.tmp';
    const toWrite = withoutEnvOverrides(config, storedProfiles(), envOverrides());
    fs.writeFileSync(tempPath, JSON.stringify(toWrite, null, 2), 'utf-8');
    fs.renameSync(tempPath, CONFIG_PATH);
    // Profile or settings may have changed: rebuild SDK clients on next use.
    invalidateDeapiClients();

    return config;
  } catch (error) {
    console.error('[deapi-tester] Error saving config:', error);
    throw error;
  }
}

// Save partial config (backward compatibility - updates active profile)
export function saveConfig(updates: Partial<AppConfig>): AppConfig {
  const fullConfig = loadFullConfig();
  const activeProfile = fullConfig.profiles.find(p => p.id === fullConfig.activeProfileId);

  if (activeProfile) {
    if (updates.apiUrl !== undefined) activeProfile.apiUrl = updates.apiUrl;
    if (updates.apiToken !== undefined) activeProfile.apiToken = updates.apiToken;
  }

  if (updates.outputDir !== undefined) fullConfig.outputDir = updates.outputDir;
  if (updates.pollingIntervalMs !== undefined) fullConfig.pollingIntervalMs = updates.pollingIntervalMs;
  if (updates.maxPollingAttempts !== undefined) fullConfig.maxPollingAttempts = updates.maxPollingAttempts;

  saveFullConfig(fullConfig);
  return loadConfig();
}

// Get active profile
export function getActiveProfile(): ConfigProfile | undefined {
  const fullConfig = loadFullConfig();
  return fullConfig.profiles.find(p => p.id === fullConfig.activeProfileId);
}

// Set active profile
export function setActiveProfile(profileId: string): AppConfigFull {
  const fullConfig = loadFullConfig();
  const profile = fullConfig.profiles.find(p => p.id === profileId);

  if (!profile) {
    throw new Error(`Profile not found: ${profileId}`);
  }

  fullConfig.activeProfileId = profileId;
  return saveFullConfig(fullConfig);
}

// Add new profile
export function addProfile(profile: Omit<ConfigProfile, 'id'>): ConfigProfile {
  const fullConfig = loadFullConfig();
  const newProfile: ConfigProfile = {
    ...profile,
    id: generateProfileId(),
  };

  fullConfig.profiles.push(newProfile);
  saveFullConfig(fullConfig);

  return newProfile;
}

// Update profile
export function updateProfile(profileId: string, updates: Partial<Omit<ConfigProfile, 'id'>>): ConfigProfile {
  const fullConfig = loadFullConfig();
  const profile = fullConfig.profiles.find(p => p.id === profileId);

  if (!profile) {
    throw new Error(`Profile not found: ${profileId}`);
  }

  if (updates.name !== undefined) profile.name = updates.name;
  if (updates.apiUrl !== undefined) profile.apiUrl = updates.apiUrl;
  if (updates.apiToken !== undefined) profile.apiToken = updates.apiToken;
  // WebSocket fields
  if (updates.wsEnabled !== undefined) profile.wsEnabled = updates.wsEnabled;
  if (updates.wsKey !== undefined) profile.wsKey = updates.wsKey;
  if (updates.wsHost !== undefined) profile.wsHost = updates.wsHost;
  if (updates.wsPort !== undefined) profile.wsPort = updates.wsPort;
  if (updates.wsForceTLS !== undefined) profile.wsForceTLS = updates.wsForceTLS;
  if (updates.wsCluster !== undefined) profile.wsCluster = updates.wsCluster;
  if (updates.wsClientId !== undefined) profile.wsClientId = updates.wsClientId;
  if (updates.wsAuthUrl !== undefined) profile.wsAuthUrl = updates.wsAuthUrl;
  if (updates.webhookSecret !== undefined) profile.webhookSecret = updates.webhookSecret;
  if (updates.oaiUrl !== undefined) profile.oaiUrl = updates.oaiUrl;

  saveFullConfig(fullConfig);
  return profile;
}

// Duplicate an existing profile (including its token and WebSocket settings)
// under a new id. Useful for spinning up a variant of an environment without
// re-entering the token/WS config. The copy is inserted right after the source.
export function duplicateProfile(profileId: string): ConfigProfile {
  const fullConfig = loadFullConfig();
  const index = fullConfig.profiles.findIndex(p => p.id === profileId);
  if (index === -1) {
    throw new Error(`Profile not found: ${profileId}`);
  }

  // Copied as stored: not with the DEAPI_API_TOKEN / DEAPI_API_URL values the
  // active profile has in memory.
  const source = { ...fullConfig.profiles[index], ...storedProfiles().find((p) => p.id === profileId) };
  const copy: ConfigProfile = {
    ...source,
    id: generateProfileId(),
    name: `${source.name} (copy)`,
  };

  fullConfig.profiles.splice(index + 1, 0, copy);
  saveFullConfig(fullConfig);

  return copy;
}

// Delete profile
export function deleteProfile(profileId: string): AppConfigFull {
  const fullConfig = loadFullConfig();

  if (fullConfig.profiles.length <= 1) {
    throw new Error('Cannot delete the last profile');
  }

  const index = fullConfig.profiles.findIndex(p => p.id === profileId);
  if (index === -1) {
    throw new Error(`Profile not found: ${profileId}`);
  }

  fullConfig.profiles.splice(index, 1);

  // If deleted profile was active, switch to first available
  if (fullConfig.activeProfileId === profileId) {
    fullConfig.activeProfileId = fullConfig.profiles[0].id;
  }

  return saveFullConfig(fullConfig);
}

// Get config value (backward compatibility)
export function getConfigValue<K extends keyof AppConfig>(key: K): AppConfig[K] {
  const config = loadConfig();
  return config[key];
}
