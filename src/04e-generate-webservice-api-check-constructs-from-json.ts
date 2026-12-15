/**
 * Step 04e: Emit Checkly ApiCheck constructs for Uptrends WebserviceHttp /
 * WebserviceHttps monitors (SOAP services).
 *
 * Reads:
 *   exports/normalized-monitors.json  (filters type === 'WebserviceHttp' | 'WebserviceHttps')
 *
 * Writes:
 *   __checks__/soap/{public,private}/<slug>.check.ts
 *   __checks__/soap/{public,private}/index.ts
 *
 * SOAP is HTTP with an XML envelope, so the Checkly target is always
 * ApiCheck — there is no UrlMonitor route here. The migrator carries the
 * XML body through unchanged and injects a `Content-Type: text/xml` header
 * when the source monitor hasn't set one explicitly.
 *
 * Uptrends Webservice monitor → Checkly ApiCheck mapping:
 *   raw.Url                              → request.url
 *   raw.HttpMethod (default POST)        → request.method
 *   raw.RequestHeaders[]                 → request.headers (merged with text/xml default)
 *   raw.RequestBody (XML envelope)       → request.body + bodyType: "RAW"
 *   raw.UserName / Password              → request.basicAuth
 *   raw.IpVersion ("IpV6")               → request.ipFamily
 *   raw.ExpectedHttpStatusCode           → statusCode assertion (default 200)
 *   raw.MatchPatterns and friends        → textBody().contains(...) assertions
 *   LoadTimeLimit1 / LoadTimeLimit2      → degraded / maxResponseTime
 *   normalized.locations                 → locations
 *   normalized.privateLocations          → privateLocations
 *   IsActive                             → activated
 *   !GenerateAlert                       → muted
 *
 * Supports CHECKLY_SOAP_PROJECT_NAME for standalone project output.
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
import { collectMatchPatterns, deriveResponseTimes, deriveStatusCode } from './04-generate-api-check-constructs-from-json.ts';
import type { NormalizedExportFile, NormalizedMonitor, UptrendsMonitor } from './shared/types.ts';

interface GenerateOptions {
  withAlertChannels?: boolean;
}

function deriveIpFamily(raw: UptrendsMonitor): 'IPv4' | 'IPv6' | null {
  const v = (raw.IpVersion ?? '').toString().toLowerCase();
  if (v === 'ipv6' || v === 'v6') return 'IPv6';
  if (v === 'ipv4' || v === 'v4') return 'IPv4';
  return null;
}

/**
 * Merge RequestHeaders with a `Content-Type: text/xml` default. SOAP endpoints
 * require the XML content type, and Uptrends often sets it implicitly on the
 * server side rather than storing it in RequestHeaders. If the source
 * already supplies a Content-Type we leave it alone (SOAP 1.2 uses
 * `application/soap+xml` instead of `text/xml`).
 */
export function mergeSoapHeaders(
  headers: Array<{ Name: string; Value: string }> | null | undefined,
): Array<{ Name: string; Value: string }> {
  const list = Array.isArray(headers) ? [...headers] : [];
  const hasContentType = list.some((h) => (h.Name ?? '').toLowerCase() === 'content-type');
  if (!hasContentType) list.push({ Name: 'Content-Type', Value: 'text/xml; charset=utf-8' });
  return list;
}

export function generateWebserviceApiCheckCode(
  monitor: NormalizedMonitor,
  opts: GenerateOptions = {},
): string {
  const raw = monitor.raw;
  const url = (raw.Url ?? '').trim();
  if (!url) {
    throw new Error(`Uptrends ${monitor.rawType} monitor ${monitor.guid} has no Url — cannot emit ApiCheck`);
  }

  const warnings: string[] = [];
  if (raw.TlsVersion) warnings.push(`TlsVersion "${raw.TlsVersion}" has no ApiCheck equivalent and was dropped`);

  const method = ((raw.HttpMethod ?? 'POST').toString().toUpperCase().trim()) || 'POST';
  if (method !== 'POST' && method !== 'GET') {
    warnings.push(
      `SOAP monitor with HttpMethod "${method}" is unusual — kept verbatim but double-check the target accepts it`,
    );
  }

  const logicalId = uniqueLogicalId('soap', monitor.name, monitor.guid);
  const statusCode = deriveStatusCode(raw);
  const { max, degraded } = deriveResponseTimes(raw);
  const ipFamily = deriveIpFamily(raw);
  const matchPatterns = collectMatchPatterns(raw);

  const headers = mergeSoapHeaders(raw.RequestHeaders);
  const hasBody = typeof raw.RequestBody === 'string' && raw.RequestBody.length > 0;
  if (!hasBody) warnings.push('SOAP monitor has no RequestBody — ApiCheck will send an empty envelope');

  const hasBasicAuth =
    (raw.UserName ?? '').trim().length > 0 ||
    ((raw.AuthenticationType ?? '').toString().toLowerCase() === 'basic' &&
      (raw.Password ?? '').trim().length > 0);

  const assertionLines: string[] = [
    `      AssertionBuilder.statusCode().equals(${statusCode}),`,
  ];
  for (const pattern of matchPatterns) {
    assertionLines.push(`      AssertionBuilder.textBody().contains("${escapeString(pattern)}"),`);
  }

  const requestExtras: string[] = [];
  const headerLines = headers
    .map((h) => `      { key: "${escapeString(h.Name)}", value: "${escapeString(h.Value)}" }`)
    .join(',\n');
  requestExtras.push(`    headers: [\n${headerLines}\n    ],`);

  if (hasBasicAuth) {
    const userName = raw.UserName ?? '';
    const password = raw.Password ?? '';
    requestExtras.push(
      `    basicAuth: { username: "${escapeString(userName)}", password: "${escapeString(password)}" },`,
    );
  }
  if (hasBody) {
    const body = (raw.RequestBody ?? '').replace(/`/g, '\\`').replace(/\$/g, '\\$');
    requestExtras.push(`    body: \`${body}\`,`);
    requestExtras.push(`    bodyType: "RAW",`);
  }
  if (ipFamily) requestExtras.push(`    ipFamily: "${ipFamily}",`);

  const alertChannelsImport = opts.withAlertChannels
    ? '\nimport { alertChannels } from "../../../default_resources/alertChannels";\n'
    : '';
  const alertChannelsProp = opts.withAlertChannels ? '  alertChannels,\n' : '';

  const warningsBlock = warnings.length > 0
    ? warnings.map((w) => ` * WARNING: ${w}`).join('\n') + '\n'
    : '';

  const tags = tsStringArray([
    `migration_check_id:${monitor.guid}`,
    'source:uptrends',
    `uptrends:${monitor.rawType.toLowerCase()}`,
    'soap',
  ]);

  const privateLocationsLine = monitor.privateLocations.length > 0
    ? `\n  privateLocations: ${tsStringArray(monitor.privateLocations)},`
    : '';

  return `/**
 * Migrated from Uptrends ${monitor.rawType} monitor: ${monitor.guid}
${warningsBlock} */
import {
  ApiCheck,
  AssertionBuilder,
  Frequency,
} from "checkly/constructs";${alertChannelsImport}

new ApiCheck("${logicalId}", {
  name: "${escapeString(monitor.name)}",
  tags: ${tags},
  request: {
    url: "${escapeString(url)}",
    method: "${method}",
    assertions: [
${assertionLines.join('\n')}
    ],
${requestExtras.join('\n')}
  },
  frequency: Frequency.${convertFrequency(monitor.checkIntervalMinutes)},
  locations: ${tsStringArray(monitor.locations)},${privateLocationsLine}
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
  const inputFile = path.join(exportsDir, 'normalized-monitors.json');
  if (!existsSync(inputFile)) {
    console.error(`Missing ${inputFile} — run "npm run convert:api" first.`);
    process.exit(1);
  }

  const standaloneProjectName = (process.env.CHECKLY_SOAP_PROJECT_NAME ?? '').trim();
  const standalone = standaloneProjectName.length > 0;
  const destRoot = standalone
    ? path.join('./checkly-migrated', standaloneProjectName)
    : sourceRoot;

  const data = JSON.parse(await readFile(inputFile, 'utf-8')) as NormalizedExportFile;
  const soapMonitors = data.monitors.filter(
    (m) => m.type === 'WebserviceHttp' || m.type === 'WebserviceHttps',
  );

  console.log('='.repeat(60));
  console.log('Checkly ApiCheck Generator (SOAP / Webservice)');
  console.log('='.repeat(60));
  console.log(standalone ? `Mode: standalone project (${destRoot})` : `Mode: inline (${destRoot})`);
  console.log(`Webservice monitors: ${soapMonitors.length}`);

  if (soapMonitors.length === 0) {
    console.log('Nothing to generate.');
    return;
  }

  for (const lt of ['public', 'private'] as const) {
    await mkdir(path.join(destRoot, '__checks__', 'soap', lt), { recursive: true });
  }

  const indexExports: Record<'public' | 'private', string[]> = { public: [], private: [] };
  const seen = new Set<string>();
  let errorCount = 0;

  for (const monitor of soapMonitors) {
    try {
      const lt: 'public' | 'private' = monitor.privateLocations.length > 0 ? 'private' : 'public';
      let slug = sanitizeFilename(monitor.name, monitor.guid);
      if (seen.has(slug)) slug = `${slug}-${monitor.guid.slice(-8)}`;
      seen.add(slug);
      const code = generateWebserviceApiCheckCode(monitor, { withAlertChannels: standalone });
      await writeFile(path.join(destRoot, '__checks__', 'soap', lt, `${slug}.check.ts`), code, 'utf-8');
      indexExports[lt].push(`export * from "./${slug}.check";`);
    } catch (err) {
      errorCount++;
      console.error(`  failed ${monitor.guid}: ${err instanceof Error ? err.message : err}`);
    }
  }

  for (const lt of ['public', 'private'] as const) {
    const body = indexExports[lt].length ? indexExports[lt].join('\n') + '\n' : 'export {};\n';
    await writeFile(path.join(destRoot, '__checks__', 'soap', lt, 'index.ts'), body, 'utf-8');
  }

  console.log(
    `SOAP ApiCheck: ${indexExports.public.length + indexExports.private.length} ` +
      `(public: ${indexExports.public.length}, private: ${indexExports.private.length})`,
  );
  if (errorCount > 0) {
    console.log(`Errors: ${errorCount}`);
    process.exit(1);
  }
}

const __filename = fileURLToPath(import.meta.url);
if (typeof process.argv[1] === 'string' && path.resolve(__filename) === path.resolve(process.argv[1])) {
  main().catch((err) => {
    console.error('Webservice ApiCheck generator failed:', err instanceof Error ? err.message : err);
    process.exit(1);
  });
}
