import { log } from '../utils/logger.js';
import type { ShadowStrategyEvent } from './ShadowStrategyService.js';

const LOCAL_HOSTS = new Set(['127.0.0.1', 'localhost', 'host.docker.internal']);

class ShadowRecorderClient {
  private readonly sentEventIds = new Map<string, number>();
  private lastWarningAt = 0;

  private endpoint(): URL | null {
    if (!/^(?:1|true|yes)$/i.test(
      process.env.SHADOW_ALL_MATCHES_ENABLED || '',
    )) return null;
    try {
      const endpoint = new URL(
        process.env.SHADOW_RECORDER_URL || 'http://127.0.0.1:8787/shadow',
      );
      if (endpoint.protocol !== 'http:'
          || endpoint.pathname !== '/shadow'
          || !LOCAL_HOSTS.has(endpoint.hostname)) {
        this.warn('refusing non-local or invalid SHADOW_RECORDER_URL');
        return null;
      }
      return endpoint;
    } catch {
      this.warn('invalid SHADOW_RECORDER_URL');
      return null;
    }
  }

  async submitMany(events: ShadowStrategyEvent[]): Promise<void> {
    const endpoint = this.endpoint();
    if (!endpoint || events.length === 0) return;
    const pending = events.filter((event) => {
      if (this.sentEventIds.has(event.event_id)) return false;
      this.sentEventIds.set(event.event_id, Date.now());
      return true;
    });
    this.trimSentEvents();
    await Promise.allSettled(
      pending.map((event) => this.submit(endpoint, event)),
    );
  }

  private async submit(endpoint: URL, event: ShadowStrategyEvent): Promise<void> {
    const configuredTimeout = Number(
      process.env.SHADOW_RECORDER_TIMEOUT_MS || '250',
    );
    const timeoutMs = Number.isFinite(configuredTimeout)
      ? Math.min(Math.max(configuredTimeout, 50), 1000)
      : 250;
    try {
      const response = await fetch(endpoint, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(event),
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (response.status !== 202) {
        throw new Error(`unexpected status ${response.status}`);
      }
    } catch (error) {
      this.sentEventIds.delete(event.event_id);
      this.warn(`delivery failed: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  private trimSentEvents(): void {
    if (this.sentEventIds.size <= 10_000) return;
    const cutoff = Date.now() - 48 * 60 * 60 * 1000;
    for (const [eventId, sentAt] of this.sentEventIds) {
      if (sentAt < cutoff || this.sentEventIds.size > 10_000) {
        this.sentEventIds.delete(eventId);
      }
      if (this.sentEventIds.size <= 10_000) break;
    }
  }

  private warn(message: string): void {
    const now = Date.now();
    if (now - this.lastWarningAt < 60_000) return;
    this.lastWarningAt = now;
    log.warn(`[ShadowRecorder] ${message}`);
  }
}

export const shadowRecorderClient = new ShadowRecorderClient();
