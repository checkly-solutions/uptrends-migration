/**
 * Step 04c: Emit Checkly DnsMonitor constructs for Uptrends Dns monitors.
 *
 * Reads:
 *   exports/normalized-monitors.json  (filters type === 'Dns')
 *
 * Writes:
 *   __checks__/dns/{public,private}/<slug>.check.ts
 *   __checks__/dns/{public,private}/index.ts
 *
 * Uptrends Dns monitor → Checkly DnsMonitor mapping:
 *   raw.DnsQuery                        → request.query
 *   raw.DnsServer                       → request.nameServer
 *   raw.DnsExpectedResult               → DnsAssertionBuilder.textAnswer().contains(...)
 *   raw.DnsLookupType                   → request.recordType  (A / AAAA / CNAME / MX /
 *                                          NS / PTR / SOA / SRV / TXT; default A with a
 *                                          warning on unrecognized values)
 *   CheckInterval (minutes)             → frequency
 *   LoadTimeLimit1 / LoadTimeLimit2     → degraded / maxResponseTime
 *   normalized.locations                → locations
 *   normalized.privateLocations         → privateLocations
 *   IsActive                            → activated
 *   !GenerateAlert                      → muted
 *
 * Supports CHECKLY_DNS_PROJECT_NAME for standalone project output, mirroring
 * the 04b/04 pattern.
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
import type { NormalizedExportFile, NormalizedMonitor, UptrendsMonitor } from './shared/types.ts';

interface GenerateOptions {
  withAlertChannels?: boolean;
}

const KNOWN_DNS_RECORD_TYPES: ReadonlySet<string> = new Set([
  'A',
  'AAAA',
  'CNAME',
  'MX',
  'NS',
  'PTR',
  'SOA',
  'SRV',
  'TXT',
]);

const HARD_RESPONSE_TIME_CEILING_MS = 30000;
const DEFAULT_HARD_RESPONSE_TIME_MS = 15000;

function deriveResponseTimes(raw: UptrendsMonitor): { max: number; degraded: number } {
  const limit1 = typeof raw.LoadTimeLimit1 === 'number' && raw.LoadTimeLimit1 > 0 ? raw.LoadTimeLimit1 : null;
  const limit2 = typeof raw.LoadTimeLimit2 === 'number' && raw.LoadTimeLimit2 > 0 ? raw.LoadTimeLimit2 : null;
  const hardRaw = limit2 ?? limit1 ?? DEFAULT_HARD_RESPONSE_TIME_MS;
  const softRaw = limit1 ?? Math.floor(hardRaw * 0.8);
  const max = Math.min(hardRaw, HARD_RESPONSE_TIME_CEILING_MS);
  const degraded = Math.min(softRaw, Math.max(1, max - 1));
  return { max, degraded };
}

export function deriveRecordType(raw: UptrendsMonitor): { recordType: string; warning?: string } {
  const rawValue = (raw.DnsLookupType as unknown);
  if (rawValue == null || rawValue === '') return { recordType: 'A' };
  const upper = rawValue.toString().toUpperCase().trim();
  if (KNOWN_DNS_RECORD_TYPES.has(upper)) return { recordType: upper };
  return {
    recordType: 'A',
    warning: `Uptrends DnsLookupType "${rawValue}" is not a Checkly DnsMonitor recordType — defaulted to A`,
  };
}

export function generateDnsMonitorCode(monitor: NormalizedMonitor, opts: GenerateOptions = {}): string {
  const raw = monitor.raw;
  const query = (raw.DnsQuery ?? '').trim();
  if (!query) {
    throw new Error(`Uptrends Dns monitor ${monitor.guid} has no DnsQuery — cannot emit DnsMonitor`);
  }
  const warnings: string[] = [];

  const { recordType, warning: recordTypeWarning } = deriveRecordType(raw);
  if (recordTypeWarning) warnings.push(recordTypeWarning);

  const nameServer = (raw.DnsServer ?? '').trim();
  const expectedResult = (raw.DnsExpectedResult ?? '').trim();
  const { max, degraded } = deriveResponseTimes(raw);

  const logicalId = uniqueLogicalId('dns', monitor.name, monitor.guid);

  const requestLines: string[] = [
    `    recordType: "${recordType}",`,
    `    query: "${escapeString(query)}",`,
  ];
  if (nameServer) requestLines.push(`    nameServer: "${escapeString(nameServer)}",`);

  const assertionLines: string[] = [];
  if (expectedResult) {
    assertionLines.push(
      `      DnsAssertionBuilder.textAnswer().contains("${escapeString(expectedResult)}"),`,
    );
  }

  const assertionsBlock = assertionLines.length > 0
    ? `    assertions: [\n${assertionLines.join('\n')}\n    ],`
    : `    assertions: [],`;

  const alertChannelsImport = opts.withAlertChannels
    ? '\nimport { alertChannels } from "../../../default_resources/alertChannels";\n'
    : '';
  const alertChannelsProp = opts.withAlertChannels ? '  alertChannels,\n' : '';

  const tags = tsStringArray([
    `migration_check_id:${monitor.guid}`,
    'source:uptrends',
    'uptrends:dns',
  ]);

  const privateLocationsLine = monitor.privateLocations.length > 0
    ? `\n  privateLocations: ${tsStringArray(monitor.privateLocations)},`
    : '';

  const warningsBlock = warnings.length > 0
    ? warnings.map((w) => ` * WARNING: ${w}`).join('\n') + '\n'
    : '';

  return `/**
 * Migrated from Uptrends Dns monitor: ${monitor.guid}
${warningsBlock} */
import {
  DnsMonitor,
  DnsAssertionBuilder,
  Frequency,
} from "checkly/constructs";${alertChannelsImport}

new DnsMonitor("${logicalId}", {
  name: "${escapeString(monitor.name)}",
  tags: ${tags},
  request: {
${requestLines.join('\n')}
${assertionsBlock}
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

  const standaloneProjectName = (process.env.CHECKLY_DNS_PROJECT_NAME ?? '').trim();
  const standalone = standaloneProjectName.length > 0;
  const destRoot = standalone
    ? path.join('./checkly-migrated', standaloneProjectName)
    : sourceRoot;

  const data = JSON.parse(await readFile(inputFile, 'utf-8')) as NormalizedExportFile;
  const dnsMonitors = data.monitors.filter((m) => m.type === 'Dns');

  console.log('='.repeat(60));
  console.log('Checkly DnsMonitor Generator');
  console.log('='.repeat(60));
  console.log(standalone ? `Mode: standalone project (${destRoot})` : `Mode: inline (${destRoot})`);
  console.log(`Dns monitors: ${dnsMonitors.length}`);

  if (dnsMonitors.length === 0) {
    console.log('Nothing to generate.');
    return;
  }

  for (const lt of ['public', 'private'] as const) {
    await mkdir(path.join(destRoot, '__checks__', 'dns', lt), { recursive: true });
  }

  const indexExports: Record<'public' | 'private', string[]> = { public: [], private: [] };
  const seen = new Set<string>();
  let errorCount = 0;

  for (const monitor of dnsMonitors) {
    try {
      const lt: 'public' | 'private' = monitor.privateLocations.length > 0 ? 'private' : 'public';
      let slug = sanitizeFilename(monitor.name, monitor.guid);
      if (seen.has(slug)) slug = `${slug}-${monitor.guid.slice(-8)}`;
      seen.add(slug);
      const code = generateDnsMonitorCode(monitor, { withAlertChannels: standalone });
      await writeFile(path.join(destRoot, '__checks__', 'dns', lt, `${slug}.check.ts`), code, 'utf-8');
      indexExports[lt].push(`export * from "./${slug}.check";`);
    } catch (err) {
      errorCount++;
      console.error(`  failed ${monitor.guid}: ${err instanceof Error ? err.message : err}`);
    }
  }

  for (const lt of ['public', 'private'] as const) {
    const body = indexExports[lt].length ? indexExports[lt].join('\n') + '\n' : 'export {};\n';
    await writeFile(path.join(destRoot, '__checks__', 'dns', lt, 'index.ts'), body, 'utf-8');
  }

  console.log(
    `DnsMonitor: ${indexExports.public.length + indexExports.private.length} ` +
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
    console.error('DnsMonitor generator failed:', err instanceof Error ? err.message : err);
    process.exit(1);
  });
}
