/**
 * Step 04: Emit Checkly constructs for Uptrends single-request HTTP monitors
 * (Http / Https / HttpCustom).
 *
 * Reads:
 *   exports/single-request-monitors.json
 *
 * Writes:
 *   __checks__/url/{public,private}/<slug>.check.ts   UrlMonitor constructs
 *   __checks__/url/{public,private}/index.ts
 *   __checks__/api/{public,private}/<slug>.check.ts   ApiCheck constructs
 *   __checks__/api/{public,private}/index.ts
 *
 * Routing (see src/shared/http-routing.ts):
 *   - GET + no custom headers + no body + no basic auth + no HttpCustom
 *     match patterns → UrlMonitor
 *   - anything else                                   → ApiCheck
 *
 * Mapping (both paths, plus the extras ApiCheck carries):
 *   Url                               → request.url
 *   HttpMethod                        → request.method (default GET)
 *   RequestHeaders[]                  → request.headers (ApiCheck only)
 *   RequestBody                       → request.body + bodyType (ApiCheck only)
 *   UserName / Password               → request.basicAuth (ApiCheck only)
 *   IpVersion ("IpV6") / TlsVersion   → request.ipFamily, warning on TlsVersion
 *   LoadTimeLimit1                    → degradedResponseTime (soft)
 *   LoadTimeLimit2                    → maxResponseTime      (hard)
 *   ExpectedHttpStatusCode            → statusCode assertion (defaults 200)
 *   HttpCustom MatchPatterns          → textBody assertions  (ApiCheck only)
 *   normalized.locations              → locations
 *   normalized.privateLocations       → privateLocations
 *   IsActive                          → activated
 *   GenerateAlert === false           → muted
 *
 * Supports CHECKLY_HTTP_PROJECT_NAME for standalone project output, mirroring
 * the 04b/04c pattern.
 */

import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { getOutputRoot, getExportsDir } from './shared/output-config.ts';
import {
  convertFrequency,
  escapeString,
  sanitizeFilename,
  tsStringArray,
  uniqueLogicalId,
} from './shared/utils.ts';
import { shouldBeUrlMonitor } from './shared/http-routing.ts';
import type { NormalizedExportFile, NormalizedMonitor, UptrendsMonitor } from './shared/types.ts';

const SOFT_RESPONSE_TIME_CEILING_MS = 30000; // Checkly degradedResponseTime cap
const HARD_RESPONSE_TIME_CEILING_MS = 30000; // Checkly maxResponseTime cap
const DEFAULT_HARD_RESPONSE_TIME_MS = 15000;

interface GenerateOptions {
  withAlertChannels?: boolean;
}

/**
 * Pattern-field keys shared with http-routing.ts. Values can be string arrays
 * or a single string depending on the Uptrends account; both forms flatten to
 * a list of patterns to assert against the response body.
 */
const PATTERN_FIELDS = [
  'MatchPatterns',
  'PatternMatches',
  'PatternToMatch',
  'ExpectedPatterns',
  'AssertionPatterns',
] as const;

export function collectMatchPatterns(raw: UptrendsMonitor): string[] {
  const out: string[] = [];
  for (const key of PATTERN_FIELDS) {
    const value = raw[key] as unknown;
    if (Array.isArray(value)) {
      for (const v of value) {
        if (typeof v === 'string' && v.length > 0) out.push(v);
      }
    } else if (typeof value === 'string' && value.length > 0) {
      out.push(value);
    }
  }
  return out;
}

export function deriveResponseTimes(raw: UptrendsMonitor): { max: number; degraded: number } {
  const limit1 = typeof raw.LoadTimeLimit1 === 'number' && raw.LoadTimeLimit1 > 0 ? raw.LoadTimeLimit1 : null;
  const limit2 = typeof raw.LoadTimeLimit2 === 'number' && raw.LoadTimeLimit2 > 0 ? raw.LoadTimeLimit2 : null;
  // LoadTimeLimit1 is Uptrends' soft threshold (degraded); LoadTimeLimit2 the hard limit.
  // If only one is set, use it for both soft and hard.
  const hardRaw = limit2 ?? limit1 ?? DEFAULT_HARD_RESPONSE_TIME_MS;
  const softRaw = limit1 ?? Math.floor(hardRaw * 0.8);
  const max = Math.min(hardRaw, HARD_RESPONSE_TIME_CEILING_MS);
  const degraded = Math.min(softRaw, Math.max(1, max - 1), SOFT_RESPONSE_TIME_CEILING_MS);
  return { max, degraded };
}

export function deriveStatusCode(raw: UptrendsMonitor): number {
  const v = raw.ExpectedHttpStatusCode;
  if (typeof v === 'number' && v >= 100 && v < 600) return v;
  if (typeof v === 'string') {
    const n = Number(v);
    if (Number.isInteger(n) && n >= 100 && n < 600) return n;
  }
  return 200;
}

function deriveIpFamily(raw: UptrendsMonitor): 'IPv4' | 'IPv6' | null {
  const v = (raw.IpVersion ?? '').toString().toLowerCase();
  if (v === 'ipv6' || v === 'v6') return 'IPv6';
  if (v === 'ipv4' || v === 'v4') return 'IPv4';
  return null;
}

/** Detect a sensible bodyType from Content-Type headers; falls back to RAW. */
function detectBodyType(headers: Array<{ Name: string; Value: string }> | null | undefined): string {
  if (!Array.isArray(headers)) return 'RAW';
  const ct = headers.find((h) => (h.Name ?? '').toLowerCase() === 'content-type');
  if (!ct) return 'RAW';
  const value = (ct.Value ?? '').toLowerCase();
  if (value.includes('application/json')) return 'JSON';
  if (value.includes('application/xml') || value.includes('text/xml')) return 'RAW';
  if (value.includes('application/x-www-form-urlencoded')) return 'FORM';
  if (value.includes('text/plain')) return 'RAW';
  return 'RAW';
}

function commonTags(monitor: NormalizedMonitor): string[] {
  return [
    `migration_check_id:${monitor.guid}`,
    'source:uptrends',
    `uptrends:${monitor.rawType.toLowerCase()}`,
  ];
}

function warningsBlock(warnings: string[]): string {
  if (warnings.length === 0) return '';
  return warnings.map((w) => ` * WARNING: ${w}`).join('\n') + '\n';
}

function privateLocationsLine(monitor: NormalizedMonitor): string {
  if (monitor.privateLocations.length === 0) return '';
  return `\n  privateLocations: ${tsStringArray(monitor.privateLocations)},`;
}

export function generateUrlMonitorCode(monitor: NormalizedMonitor, opts: GenerateOptions = {}): string {
  const raw = monitor.raw;
  const url = (raw.Url ?? '').trim();
  if (!url) {
    throw new Error(`Uptrends monitor ${monitor.guid} has no Url — cannot emit UrlMonitor`);
  }
  const warnings: string[] = [];
  if (raw.TlsVersion) warnings.push(`TlsVersion "${raw.TlsVersion}" has no UrlMonitor equivalent and was dropped`);

  const logicalId = uniqueLogicalId('url', monitor.name, monitor.guid);
  const statusCode = deriveStatusCode(raw);
  const { max, degraded } = deriveResponseTimes(raw);
  const ipFamily = deriveIpFamily(raw);
  const ipFamilyLine = ipFamily ? `    ipFamily: "${ipFamily}",\n` : '';

  const alertChannelsImport = opts.withAlertChannels
    ? '\nimport { alertChannels } from "../../../default_resources/alertChannels";\n'
    : '';
  const alertChannelsProp = opts.withAlertChannels ? '  alertChannels,\n' : '';

  return `/**
 * Migrated from Uptrends ${monitor.rawType} monitor: ${monitor.guid}
${warningsBlock(warnings)} */
import {
  UrlMonitor,
  UrlAssertionBuilder,
  Frequency,
} from "checkly/constructs";${alertChannelsImport}

new UrlMonitor("${logicalId}", {
  name: "${escapeString(monitor.name)}",
  tags: ${tsStringArray(commonTags(monitor))},
  request: {
    url: "${escapeString(url)}",
    followRedirects: true,
${ipFamilyLine}    assertions: [
      UrlAssertionBuilder.statusCode().equals(${statusCode}),
    ],
  },
  frequency: Frequency.${convertFrequency(monitor.checkIntervalMinutes)},
  locations: ${tsStringArray(monitor.locations)},${privateLocationsLine(monitor)}
  degradedResponseTime: ${degraded},
  maxResponseTime: ${max},
  activated: ${monitor.isActive},
  muted: ${!monitor.generateAlert},
${alertChannelsProp}});
`;
}

export function generateApiCheckCode(monitor: NormalizedMonitor, opts: GenerateOptions = {}): string {
  const raw = monitor.raw;
  const url = (raw.Url ?? '').trim();
  if (!url) {
    throw new Error(`Uptrends monitor ${monitor.guid} has no Url — cannot emit ApiCheck`);
  }
  const warnings: string[] = [];
  if (raw.TlsVersion) warnings.push(`TlsVersion "${raw.TlsVersion}" has no ApiCheck equivalent and was dropped`);
  const authType = (raw.AuthenticationType ?? '').toString().trim();
  if (authType && authType.toLowerCase() !== 'none' && authType.toLowerCase() !== 'basic') {
    warnings.push(
      `AuthenticationType "${authType}" has no direct ApiCheck mapping — only Basic auth is emitted; adjust manually if the source uses NTLM / Digest / OAuth`,
    );
  }

  const method = ((raw.HttpMethod ?? 'GET').toString().toUpperCase().trim()) || 'GET';
  const logicalId = uniqueLogicalId('api', monitor.name, monitor.guid);
  const statusCode = deriveStatusCode(raw);
  const { max, degraded } = deriveResponseTimes(raw);
  const ipFamily = deriveIpFamily(raw);
  const matchPatterns = collectMatchPatterns(raw);

  const headers = Array.isArray(raw.RequestHeaders) ? raw.RequestHeaders : [];
  const bodyType = detectBodyType(headers);
  const hasBody = typeof raw.RequestBody === 'string' && raw.RequestBody.length > 0;
  const hasBasicAuth =
    (raw.UserName ?? '').trim().length > 0 ||
    (authType.toLowerCase() === 'basic' && (raw.Password ?? '').trim().length > 0);

  const assertionLines: string[] = [
    `      AssertionBuilder.statusCode().equals(${statusCode}),`,
  ];
  for (const pattern of matchPatterns) {
    assertionLines.push(`      AssertionBuilder.textBody().contains("${escapeString(pattern)}"),`);
  }

  const requestExtras: string[] = [];
  if (headers.length > 0) {
    const headerLines = headers
      .map((h) => `      { key: "${escapeString(h.Name)}", value: "${escapeString(h.Value)}" }`)
      .join(',\n');
    requestExtras.push(`    headers: [\n${headerLines}\n    ],`);
  }
  if (hasBasicAuth) {
    const userName = raw.UserName ?? '';
    const password = raw.Password ?? '';
    requestExtras.push(
      `    basicAuth: { username: "${escapeString(userName)}", password: "${escapeString(password)}" },`,
    );
  }
  if (hasBody) {
    requestExtras.push(`    body: \`${(raw.RequestBody ?? '').replace(/`/g, '\\`').replace(/\$/g, '\\$')}\`,`);
    requestExtras.push(`    bodyType: "${bodyType}",`);
  }
  if (ipFamily) requestExtras.push(`    ipFamily: "${ipFamily}",`);

  const alertChannelsImport = opts.withAlertChannels
    ? '\nimport { alertChannels } from "../../../default_resources/alertChannels";\n'
    : '';
  const alertChannelsProp = opts.withAlertChannels ? '  alertChannels,\n' : '';

  return `/**
 * Migrated from Uptrends ${monitor.rawType} monitor: ${monitor.guid}
${warningsBlock(warnings)} */
import {
  ApiCheck,
  AssertionBuilder,
  Frequency,
} from "checkly/constructs";${alertChannelsImport}

new ApiCheck("${logicalId}", {
  name: "${escapeString(monitor.name)}",
  tags: ${tsStringArray(commonTags(monitor))},
  request: {
    url: "${escapeString(url)}",
    method: "${method}",
    assertions: [
${assertionLines.join('\n')}
    ],
${requestExtras.join('\n')}${requestExtras.length > 0 ? '\n' : ''}  },
  frequency: Frequency.${convertFrequency(monitor.checkIntervalMinutes)},
  locations: ${tsStringArray(monitor.locations)},${privateLocationsLine(monitor)}
  degradedResponseTime: ${degraded},
  maxResponseTime: ${max},
  activated: ${monitor.isActive},
  muted: ${!monitor.generateAlert},
${alertChannelsProp}});
`;
}

async function main(): Promise<void> {
  const sourceRoot = await getOutputRoot();
  const exportsDir = await getExportsDir();
  const inputFile = path.join(exportsDir, 'single-request-monitors.json');
  if (!existsSync(inputFile)) {
    console.error(`Missing ${inputFile} — run "npm run filter-transaction" first.`);
    process.exit(1);
  }

  const data = JSON.parse(await readFile(inputFile, 'utf-8')) as Pick<NormalizedExportFile, 'monitors'> & {
    count: number;
  };
  const httpMonitors = data.monitors.filter(
    (m) => m.type === 'Http' || m.type === 'Https' || m.type === 'HttpCustom',
  );

  const standaloneProjectName = (process.env.CHECKLY_HTTP_PROJECT_NAME ?? '').trim();
  const standalone = standaloneProjectName.length > 0;
  const destRoot = standalone
    ? path.join('./checkly-migrated', standaloneProjectName)
    : sourceRoot;

  console.log('='.repeat(60));
  console.log('Checkly Http Generator (UrlMonitor + ApiCheck)');
  console.log('='.repeat(60));
  console.log(standalone ? `Mode: standalone project (${destRoot})` : `Mode: inline (${destRoot})`);
  console.log(`HTTP-like monitors: ${httpMonitors.length}`);

  if (httpMonitors.length === 0) {
    console.log('Nothing to generate.');
    return;
  }

  const counts: Record<'url' | 'api', Record<'public' | 'private', number>> = {
    url: { public: 0, private: 0 },
    api: { public: 0, private: 0 },
  };
  const indexExports: Record<'url' | 'api', Record<'public' | 'private', string[]>> = {
    url: { public: [], private: [] },
    api: { public: [], private: [] },
  };
  const seen: Record<'url' | 'api', Set<string>> = { url: new Set(), api: new Set() };
  let errorCount = 0;

  for (const target of ['url', 'api'] as const) {
    for (const lt of ['public', 'private'] as const) {
      await mkdir(path.join(destRoot, '__checks__', target, lt), { recursive: true });
    }
  }

  for (const monitor of httpMonitors) {
    try {
      const target: 'url' | 'api' = shouldBeUrlMonitor(monitor) ? 'url' : 'api';
      const lt: 'public' | 'private' = monitor.privateLocations.length > 0 ? 'private' : 'public';
      let slug = sanitizeFilename(monitor.name, monitor.guid);
      if (seen[target].has(slug)) slug = `${slug}-${monitor.guid.slice(-8)}`;
      seen[target].add(slug);

      const code =
        target === 'url'
          ? generateUrlMonitorCode(monitor, { withAlertChannels: standalone })
          : generateApiCheckCode(monitor, { withAlertChannels: standalone });

      const filename = `${slug}.check.ts`;
      await writeFile(path.join(destRoot, '__checks__', target, lt, filename), code, 'utf-8');
      counts[target][lt]++;
      indexExports[target][lt].push(`export * from "./${slug}.check";`);
    } catch (err) {
      errorCount++;
      console.error(`  failed ${monitor.guid}: ${err instanceof Error ? err.message : err}`);
    }
  }

  for (const target of ['url', 'api'] as const) {
    for (const lt of ['public', 'private'] as const) {
      const body = indexExports[target][lt].length
        ? indexExports[target][lt].join('\n') + '\n'
        : 'export {};\n';
      await writeFile(path.join(destRoot, '__checks__', target, lt, 'index.ts'), body, 'utf-8');
    }
  }

  console.log(
    `UrlMonitor: ${counts.url.public + counts.url.private} (public: ${counts.url.public}, private: ${counts.url.private})`,
  );
  console.log(
    `ApiCheck:   ${counts.api.public + counts.api.private} (public: ${counts.api.public}, private: ${counts.api.private})`,
  );
  if (errorCount > 0) {
    console.log(`Errors: ${errorCount}`);
    process.exit(1);
  }
}

const __filename = fileURLToPath(import.meta.url);
if (typeof process.argv[1] === 'string' && path.resolve(__filename) === path.resolve(process.argv[1])) {
  main().catch((err) => {
    console.error('HTTP generator failed:', err instanceof Error ? err.message : err);
    process.exit(1);
  });
}
