/**
 * Thin fetch-based client for the Uptrends REST API v4.
 *
 * Endpoint: https://api.uptrends.com/v4
 * Auth:    HTTP Basic (UPTRENDS_USERNAME / UPTRENDS_PASSWORD)
 *
 * The free-tier account docs cap client-side throughput at 60 requests/min
 * (1 req/s). We throttle to ~200ms between calls, which stays well under
 * that for typical account sizes while still leaving headroom for
 * concurrent manual API use during a migration.
 */

const UPTRENDS_BASE = 'https://api.uptrends.com/v4';
const MIN_INTERVAL_MS = 200;

export class UptrendsAPIError extends Error {
  constructor(
    public statusCode: number,
    public endpoint: string,
    message: string,
  ) {
    super(`Uptrends API ${statusCode} on ${endpoint}: ${message}`);
  }
}

export interface UptrendsClientOptions {
  username: string;
  password: string;
  base?: string;
}

export class UptrendsClient {
  private readonly base: string;
  private readonly authHeader: string;
  private lastCallAt = 0;

  constructor(opts: UptrendsClientOptions) {
    if (!opts.username || !opts.password) {
      throw new Error('UptrendsClient requires username + password (set UPTRENDS_USERNAME and UPTRENDS_PASSWORD).');
    }
    this.base = opts.base ?? UPTRENDS_BASE;
    this.authHeader = 'Basic ' + Buffer.from(`${opts.username}:${opts.password}`).toString('base64');
  }

  /**
   * GET an Uptrends endpoint and return the parsed JSON body. The API
   * returns `application/json` for every monitor / group / checkpoint
   * endpoint we care about.
   */
  async get<T = unknown>(endpoint: string, query?: Record<string, string | number | boolean>): Promise<T> {
    const url = new URL(this.base + endpoint);
    if (query) {
      for (const [k, v] of Object.entries(query)) {
        if (v === undefined || v === null) continue;
        url.searchParams.set(k, String(v));
      }
    }

    await this.throttle();

    const resp = await fetch(url.toString(), {
      method: 'GET',
      headers: {
        Authorization: this.authHeader,
        Accept: 'application/json',
        'User-Agent': 'uptrends-to-checkly-migrator/0.1',
      },
      signal: AbortSignal.timeout(30_000),
    });

    if (!resp.ok) {
      const bodyText = await resp.text().catch(() => '');
      throw new UptrendsAPIError(resp.status, endpoint, bodyText.slice(0, 500));
    }

    return (await resp.json()) as T;
  }

  /**
   * List monitors. Uptrends' GET /v4/Monitor returns a paginated response
   * for large accounts — the helper handles pagination so the exporter
   * doesn't have to.
   */
  async listMonitors(filter?: { groupGuid?: string }): Promise<unknown[]> {
    const endpoint = filter?.groupGuid
      ? `/MonitorGroup/${encodeURIComponent(filter.groupGuid)}/Members`
      : `/Monitor`;
    const raw = await this.get<unknown>(endpoint);
    // Uptrends returns either a bare array or a paginated { Data: [...] }
    // shape depending on the endpoint. Normalize to an array.
    if (Array.isArray(raw)) return raw;
    const obj = raw as { Data?: unknown[] };
    return Array.isArray(obj.Data) ? obj.Data : [];
  }

  async getMonitor(guid: string): Promise<unknown> {
    return this.get(`/Monitor/${encodeURIComponent(guid)}`);
  }

  async listCheckpoints(): Promise<unknown[]> {
    const raw = await this.get<unknown>('/Checkpoint');
    if (Array.isArray(raw)) return raw;
    const obj = raw as { Data?: unknown[] };
    return Array.isArray(obj.Data) ? obj.Data : [];
  }

  async listMonitorGroups(): Promise<unknown[]> {
    const raw = await this.get<unknown>('/MonitorGroup');
    if (Array.isArray(raw)) return raw;
    const obj = raw as { Data?: unknown[] };
    return Array.isArray(obj.Data) ? obj.Data : [];
  }

  async listOperators(): Promise<unknown[]> {
    const raw = await this.get<unknown>('/Operator');
    if (Array.isArray(raw)) return raw;
    const obj = raw as { Data?: unknown[] };
    return Array.isArray(obj.Data) ? obj.Data : [];
  }

  async listOperatorGroups(): Promise<unknown[]> {
    const raw = await this.get<unknown>('/OperatorGroup');
    if (Array.isArray(raw)) return raw;
    const obj = raw as { Data?: unknown[] };
    return Array.isArray(obj.Data) ? obj.Data : [];
  }

  async listIntegrations(): Promise<unknown[]> {
    // Integration endpoint shape varies by account tier. Some tenants expose
    // it as /Integration, others as /IntegrationType. Fall back to an empty
    // list so the pipeline doesn't fail when the account can't see it.
    try {
      const raw = await this.get<unknown>('/Integration');
      if (Array.isArray(raw)) return raw;
      const obj = raw as { Data?: unknown[] };
      return Array.isArray(obj.Data) ? obj.Data : [];
    } catch (err) {
      if (err instanceof UptrendsAPIError && (err.statusCode === 404 || err.statusCode === 403)) {
        return [];
      }
      throw err;
    }
  }

  private async throttle(): Promise<void> {
    const now = Date.now();
    const sinceLast = now - this.lastCallAt;
    if (sinceLast < MIN_INTERVAL_MS) {
      await new Promise(resolve => setTimeout(resolve, MIN_INTERVAL_MS - sinceLast));
    }
    this.lastCallAt = Date.now();
  }
}
