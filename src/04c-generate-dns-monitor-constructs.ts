/**
 * Step 04c: Emit Checkly DnsMonitor constructs for Uptrends Dns monitors.
 *
 * STATUS: scaffolding stub. The target mapping is documented in README.md.
 *
 * Next implementation steps:
 *   - raw.DnsQuery → request.query
 *   - raw.DnsServer → request.nameServer
 *   - raw.DnsExpectedResult → DnsAssertionBuilder.textAnswer().contains(...)
 *   - Default recordType: 'A' and emit a WARNING comment for anything else
 *   - Public vs private split (monitor.privateLocations.length > 0 → private/)
 *   - Inline vs standalone mode (CHECKLY_DNS_PROJECT_NAME)
 */

import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { getExportsDir } from './shared/output-config.ts';
import type { NormalizedExportFile } from './shared/types.ts';

async function main(): Promise<void> {
  const exportsDir = await getExportsDir();
  const data = JSON.parse(
    await readFile(path.join(exportsDir, 'normalized-monitors.json'), 'utf-8'),
  ) as NormalizedExportFile;
  const dns = data.monitors.filter(m => m.type === 'Dns');
  console.log('='.repeat(60));
  console.log('Checkly DnsMonitor Generator (stub)');
  console.log('='.repeat(60));
  console.log(`  Dns monitors found: ${dns.length}`);
  console.log(`  TODO: emit DnsMonitor .check.ts files — see README's "What Gets Migrated" table`);
}

const __filename = fileURLToPath(import.meta.url);
if (typeof process.argv[1] === 'string' && path.resolve(__filename) === path.resolve(process.argv[1])) {
  main().catch(err => {
    console.error('DnsMonitor generator failed:', err instanceof Error ? err.message : err);
    process.exit(1);
  });
}
