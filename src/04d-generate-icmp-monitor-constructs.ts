/**
 * Step 04d: Emit Checkly IcmpMonitor constructs for Uptrends Ping monitors.
 *
 * Reads:
 *   exports/normalized-monitors.json  (filters type === 'Ping')
 *
 * Writes:
 *   __checks__/icmp/{public,private}/<slug>.check.ts
 *   __checks__/icmp/{public,private}/index.ts
 *
 * Uptrends Ping monitor → Checkly IcmpMonitor mapping:
 *   raw.NetworkAddress (preferred)      → request.hostname
 *     or raw.Url (fallback)               (strips scheme + path when a URL is set)
 *   raw.IpVersion ("IpV6")              → request.ipFamily
 *   CheckInterval (minutes)             → frequency
 *   LoadTimeLimit1 / LoadTimeLimit2     → degraded / maxResponseTime
 *   normalized.locations                → locations
 *   normalized.privateLocations         → privateLocations
 *   IsActive                            → activated
 *   !GenerateAlert                      → muted
 *
 * Supports CHECKLY_ICMP_PROJECT_NAME for standalone project output.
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

function deriveIpFamily(raw: UptrendsMonitor): 'IPv4' | 'IPv6' | null {
  const v = (raw.IpVersion ?? '').toString().toLowerCase();
  if (v === 'ipv6' || v === 'v6') return 'IPv6';
  if (v === 'ipv4' || v === 'v4') return 'IPv4';
  return null;
}

/**
 * IcmpMonitor's hostname must be a bare host (no scheme, no path). Uptrends
 * Ping monitors normally carry the target in NetworkAddress, but older or
 * migrated tenants sometimes store it under Url instead. Try both and
 * strip any URL ornamentation.
 */
export function deriveHostname(raw: UptrendsMonitor): string {
  const candidate = (raw.NetworkAddress ?? raw.Url ?? '').trim();
  if (!candidate) return '';
  if (!/^[a-z]+:\/\//i.test(candidate)) return candidate;
  try {
    return new URL(candidate).hostname;
  } catch {
    return candidate.replace(/^[a-z]+:\/\//i, '').replace(/\/.*$/, '');
  }
}

export function generateIcmpMonitorCode(monitor: NormalizedMonitor, opts: GenerateOptions = {}): string {
  const raw = monitor.raw;
  const hostname = deriveHostname(raw);
  if (!hostname) {
    throw new Error(
      `Uptrends Ping monitor ${monitor.guid} has no NetworkAddress or Url — cannot emit IcmpMonitor`,
    );
  }

  const logicalId = uniqueLogicalId('icmp', monitor.name, monitor.guid);
  const ipFamily = deriveIpFamily(raw);
  const { max, degraded } = deriveResponseTimes(raw);

  const requestLines = [`    hostname: "${escapeString(hostname)}",`];
  if (ipFamily) requestLines.push(`    ipFamily: "${ipFamily}",`);

  const alertChannelsImport = opts.withAlertChannels
    ? '\nimport { alertChannels } from "../../../default_resources/alertChannels";\n'
    : '';
  const alertChannelsProp = opts.withAlertChannels ? '  alertChannels,\n' : '';

  const tags = tsStringArray([
    `migration_check_id:${monitor.guid}`,
    'source:uptrends',
    'uptrends:ping',
  ]);

  const privateLocationsLine = monitor.privateLocations.length > 0
    ? `\n  privateLocations: ${tsStringArray(monitor.privateLocations)},`
    : '';

  return `/**
 * Migrated from Uptrends Ping monitor: ${monitor.guid}
 */
import {
  IcmpMonitor,
  Frequency,
} from "checkly/constructs";${alertChannelsImport}

new IcmpMonitor("${logicalId}", {
  name: "${escapeString(monitor.name)}",
  tags: ${tags},
  request: {
${requestLines.join('\n')}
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

  const standaloneProjectName = (process.env.CHECKLY_ICMP_PROJECT_NAME ?? '').trim();
  const standalone = standaloneProjectName.length > 0;
  const destRoot = standalone
    ? path.join('./checkly-migrated', standaloneProjectName)
    : sourceRoot;

  const data = JSON.parse(await readFile(inputFile, 'utf-8')) as NormalizedExportFile;
  const pingMonitors = data.monitors.filter((m) => m.type === 'Ping');

  console.log('='.repeat(60));
  console.log('Checkly IcmpMonitor Generator');
  console.log('='.repeat(60));
  console.log(standalone ? `Mode: standalone project (${destRoot})` : `Mode: inline (${destRoot})`);
  console.log(`Ping monitors: ${pingMonitors.length}`);

  if (pingMonitors.length === 0) {
    console.log('Nothing to generate.');
    return;
  }

  for (const lt of ['public', 'private'] as const) {
    await mkdir(path.join(destRoot, '__checks__', 'icmp', lt), { recursive: true });
  }

  const indexExports: Record<'public' | 'private', string[]> = { public: [], private: [] };
  const seen = new Set<string>();
  let errorCount = 0;

  for (const monitor of pingMonitors) {
    try {
      const lt: 'public' | 'private' = monitor.privateLocations.length > 0 ? 'private' : 'public';
      let slug = sanitizeFilename(monitor.name, monitor.guid);
      if (seen.has(slug)) slug = `${slug}-${monitor.guid.slice(-8)}`;
      seen.add(slug);
      const code = generateIcmpMonitorCode(monitor, { withAlertChannels: standalone });
      await writeFile(path.join(destRoot, '__checks__', 'icmp', lt, `${slug}.check.ts`), code, 'utf-8');
      indexExports[lt].push(`export * from "./${slug}.check";`);
    } catch (err) {
      errorCount++;
      console.error(`  failed ${monitor.guid}: ${err instanceof Error ? err.message : err}`);
    }
  }

  for (const lt of ['public', 'private'] as const) {
    const body = indexExports[lt].length ? indexExports[lt].join('\n') + '\n' : 'export {};\n';
    await writeFile(path.join(destRoot, '__checks__', 'icmp', lt, 'index.ts'), body, 'utf-8');
  }

  console.log(
    `IcmpMonitor: ${indexExports.public.length + indexExports.private.length} ` +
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
    console.error('IcmpMonitor generator failed:', err instanceof Error ? err.message : err);
    process.exit(1);
  });
}
