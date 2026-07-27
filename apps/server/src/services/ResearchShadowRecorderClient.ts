const ROUTES = new Set(['/remine-shadow/bar', '/remine-shadow/event']);

function validatedUrl(raw: string, route: string): URL {
  const url = new URL(raw);
  if (url.protocol !== 'http:' || !['127.0.0.1', 'localhost'].includes(url.hostname)
      || url.username || url.password || url.search || url.hash || url.pathname !== route
      || !ROUTES.has(route)) {
    throw new Error('research shadow recorder URL must be exact local route ' + route);
  }
  return url;
}

export class ResearchShadowRecorderClient {
  private completed = new Set<string>();
  private pending = new Map<string, Promise<void>>();

  constructor(
    private readonly barUrl = 'http://127.0.0.1:8788/remine-shadow/bar',
    private readonly eventUrl = 'http://127.0.0.1:8788/remine-shadow/event',
    private readonly timeoutMs = 1_500,
    private readonly retries = 2,
  ) {
    validatedUrl(barUrl, '/remine-shadow/bar');
    validatedUrl(eventUrl, '/remine-shadow/event');
  }

  postBar(payload: Record<string, unknown>): Promise<void> {
    return this.submit(String(payload.bar_id), this.barUrl, payload);
  }

  postEvent(payload: Record<string, unknown>): Promise<void> {
    return this.submit(String(payload.event_id), this.eventUrl, payload);
  }

  private submit(id: string, rawUrl: string, payload: Record<string, unknown>): Promise<void> {
    if (!/^[0-9a-f]{64}$/.test(id)) return Promise.reject(new Error('stable payload ID is invalid'));
    if (this.completed.has(id)) return Promise.resolve();
    const existing = this.pending.get(id);
    if (existing) return existing;
    const operation = this.send(rawUrl, payload).then(() => {
      this.completed.add(id);
    }).finally(() => {
      this.pending.delete(id);
    });
    this.pending.set(id, operation);
    return operation;
  }

  private async send(url: string, payload: Record<string, unknown>): Promise<void> {
    let failure: unknown;
    for (let attempt = 0; attempt <= this.retries; attempt += 1) {
      try {
        const response = await fetch(url, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(payload),
          signal: AbortSignal.timeout(this.timeoutMs),
        });
        if (response.ok) return;
        if (response.status < 500) throw new Error('recorder rejected payload: ' + response.status);
        failure = new Error('recorder unavailable: ' + response.status);
      } catch (error) {
        failure = error;
      }
    }
    throw failure instanceof Error ? failure : new Error('recorder request failed');
  }
}
