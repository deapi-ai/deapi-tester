import * as fs from 'fs';
import * as path from 'path';
import { WebhookRecord } from './types';

// Webhook deliveries received at /api/webhooks/deapi, newest first.
// Local JSON like the job history (data/ is git-ignored).
const WEBHOOKS_PATH = path.join(process.cwd(), 'data', 'webhooks.json');
const MAX_WEBHOOKS = 200;

export function loadWebhooks(): WebhookRecord[] {
  try {
    if (!fs.existsSync(WEBHOOKS_PATH)) return [];
    return JSON.parse(fs.readFileSync(WEBHOOKS_PATH, 'utf-8')) as WebhookRecord[];
  } catch (error) {
    console.error('[deapi-tester] Error loading webhooks:', error);
    return [];
  }
}

function saveWebhooks(records: WebhookRecord[]): void {
  fs.mkdirSync(path.dirname(WEBHOOKS_PATH), { recursive: true });
  const tempPath = WEBHOOKS_PATH + '.tmp';
  fs.writeFileSync(tempPath, JSON.stringify(records.slice(0, MAX_WEBHOOKS), null, 2), 'utf-8');
  fs.renameSync(tempPath, WEBHOOKS_PATH);
}

export function addWebhook(record: WebhookRecord): void {
  saveWebhooks([record, ...loadWebhooks()]);
}

export function clearWebhooks(): void {
  saveWebhooks([]);
}
