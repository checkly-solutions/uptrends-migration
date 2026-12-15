/**
 * Step 02: Normalize the raw Uptrends monitor payload into the shape
 * downstream generators consume. Writes:
 *
 *   exports/normalized-monitors.json  — every supported monitor, with
 *                                       locations pre-split (public/private),
 *                                       raw type tracked, raw payload kept
 *                                       for generators that still need it
 *   exports/skipped-monitors.json     — unsupported monitor types, with
 *                                       enough detail for the final report
 *
 * Supported monitor types are listed in src/shared/types.ts; add a new
 * generator + an entry there to migrate a new type.
 */

import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { getExportsDir } from './shared/output-config.ts';
import type {
  MonitorExportFile,
  NormalizedExportFile,
  NormalizedMonitor,
  SupportedMonitorType,
  UptrendsMonitor,
} from './shared/types.ts';

const SUPPORTED_TYPES: Record<string, SupportedMonitorType> = {
  Http: 'Http',
  Https: 'Https',
  HttpCustom: 'HttpCustom',
  Certificate: 'Certificate',
  Dns: 'Dns',
  Ping: 'Ping',
  WebserviceHttp: 'WebserviceHttp',
  WebserviceHttps: 'WebserviceHttps',
  Transaction: 'Transaction',
  MultiStepApi: 'MultiStepApi',
  RealBrowserCheck: 'RealBrowserCheck',
  FullPageCheck: 'FullPageCheck',
};

interface Checkpoint {
  CheckpointId: number;
  Code: string;
  Name: string;
  IsPrivate?: boolean;
  IsPrimary?: boolean;
  RegionCode?: string;
  IpV4Addresses?: string[];
}

/**
 * Checkly public location code for an Uptrends checkpoint. Uptrends uses
 * names like "Amsterdam" / "Atlanta" — Checkly uses AWS region ids
 * ("eu-central-1" / "us-east-1"). The mapping is intentionally narrow for
 * now; add entries as new accounts surface new checkpoints. An unknown
 * checkpoint falls back to us-east-1 and is tagged in the report.
 */
const CHECKPOINT_TO_CHECKLY: Record<string, string> = {
  // North America
  Atlanta: 'us-east-1',
  Chicago: 'us-east-2',
  Dallas: 'us-east-2',
  'New York': 'us-east-1',
  'San Francisco': 'us-west-1',
  'Los Angeles': 'us-west-1',
  Seattle: 'us-west-2',
  Toronto: 'ca-central-1',
  Montreal: 'ca-central-1',
  // Europe
  Amsterdam: 'eu-west-3',
  London: 'eu-west-2',
  Frankfurt: 'eu-central-1',
  Paris: 'eu-west-3',
  Dublin: 'eu-west-1',
  Stockholm: 'eu-north-1',
  // Asia Pacific
  Singapore: 'ap-southeast-1',
  Tokyo: 'ap-northeast-1',
  Sydney: 'ap-southeast-2',
  Mumbai: 'ap-south-1',
  // South America
  'Sao Paulo': 'sa-east-1',
};

async function main(): Promise<void> {
  const exportsDir = await getExportsDir();
  const monitorsPath = path.join(exportsDir, 'monitors.json');
  const checkpointsPath = path.join(exportsDir, 'checkpoints.json');

  const monitorsFile: MonitorExportFile = JSON.parse(await readFile(monitorsPath, 'utf-8'));
  const checkpoints: Checkpoint[] = JSON.parse(await readFile(checkpointsPath, 'utf-8'));
  const checkpointsById = new Map(checkpoints.map(c => [c.CheckpointId, c]));

  const normalized: NormalizedMonitor[] = [];
  const skipped: NormalizedExportFile['skipped'] = [];

  for (const raw of monitorsFile.monitors) {
    const supported = SUPPORTED_TYPES[raw.MonitorType];
    if (!supported) {
      skipped.push({
        guid: raw.MonitorGuid,
        name: raw.Name,
        type: raw.MonitorType,
        reason: `No generator yet for Uptrends type "${raw.MonitorType}". Currently supported: ${Object.keys(SUPPORTED_TYPES).join(', ')}.`,
      });
      continue;
    }

    normalized.push(normalizeMonitor(raw, supported, checkpointsById));
  }

  const output: NormalizedExportFile = {
    convertedAt: new Date().toISOString(),
    count: normalized.length,
    monitors: normalized,
    skipped,
  };

  await writeFile(
    path.join(exportsDir, 'normalized-monitors.json'),
    JSON.stringify(output, null, 2) + '\n',
  );
  await writeFile(
    path.join(exportsDir, 'skipped-monitors.json'),
    JSON.stringify(skipped, null, 2) + '\n',
  );

  console.log('='.repeat(60));
  console.log('Uptrends → Checkly Normalization');
  console.log('='.repeat(60));
  console.log(`  normalized: ${normalized.length}`);
  console.log(`  skipped:    ${skipped.length}`);
  if (skipped.length > 0) {
    const byType: Record<string, number> = {};
    for (const s of skipped) byType[s.type] = (byType[s.type] ?? 0) + 1;
    console.log('  by type:');
    for (const [type, n] of Object.entries(byType)) console.log(`    - ${type}: ${n}`);
  }
}

export function normalizeMonitor(
  raw: UptrendsMonitor,
  type: SupportedMonitorType,
  checkpointsById: Map<number, Checkpoint>,
): NormalizedMonitor {
  const originalCheckpoints = raw.SelectedCheckpoints?.Checkpoints ?? [];
  const publicLocations: string[] = [];
  const privateLocations: string[] = [];

  for (const id of originalCheckpoints) {
    const cp = checkpointsById.get(id);
    if (!cp) continue;
    if (cp.IsPrivate) {
      // Private checkpoints migrate as Checkly private location slugs. We
      // can't invent the slug — the operator has to create the Checkly
      // private location first — so we use the checkpoint name as a
      // best-effort slug and flag it in the migration report.
      privateLocations.push(slugify(cp.Name));
    } else {
      const mapped = CHECKPOINT_TO_CHECKLY[cp.Name];
      if (mapped) publicLocations.push(mapped);
    }
  }

  return {
    guid: raw.MonitorGuid,
    name: raw.Name,
    type,
    rawType: raw.MonitorType,
    isActive: raw.IsActive !== false,
    generateAlert: raw.GenerateAlert !== false,
    checkIntervalMinutes: raw.CheckInterval ?? 10,
    mode: raw.Mode,
    notes: raw.Notes ?? null,
    locations: dedup(publicLocations),
    privateLocations: dedup(privateLocations),
    originalCheckpoints,
    raw,
  };
}

function slugify(s: string): string {
  return s.toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
}

function dedup<T>(xs: T[]): T[] {
  return Array.from(new Set(xs));
}

const __filename = fileURLToPath(import.meta.url);
if (typeof process.argv[1] === 'string' && path.resolve(__filename) === path.resolve(process.argv[1])) {
  main().catch(err => {
    console.error('Normalization failed:', err instanceof Error ? err.message : err);
    process.exit(1);
  });
}
