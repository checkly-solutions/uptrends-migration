/**
 * Step 04: Emit Checkly ApiCheck constructs for Uptrends single-request
 * monitors (Http / Https / HttpCustom).
 *
 * STATUS: scaffolding stub. The target mapping is documented in README.md.
 * This stub currently reads the single-request partition from step 03,
 * logs what it would emit, and writes nothing. Replace with the full
 * generator, following the TCP/DNS generator structure in the datadog
 * migrator (checkly-solutions/datadog-export-checkly-migration).
 *
 * Next implementation steps:
 *   - Pull url / method / headers / body / expected status from monitor.raw
 *   - Build ApiCheck assertions:
 *       LoadTimeLimit1 → maxResponseTime (soft) / degradedResponseTime
 *       ExpectedHttpStatusCode → AssertionBuilder.statusCode().equals(...)
 *   - Public vs private split (monitor.privateLocations.length > 0 → private/)
 *   - Credentials (UserName / Password / AuthenticationType) → ApiCheck.request.basicAuth
 */

import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { getExportsDir } from './shared/output-config.ts';
import type { NormalizedExportFile } from './shared/types.ts';

async function main(): Promise<void> {
  const exportsDir = await getExportsDir();
  const data = JSON.parse(
    await readFile(path.join(exportsDir, 'single-request-monitors.json'), 'utf-8'),
  ) as Pick<NormalizedExportFile, 'monitors'> & { count: number };

  const http = data.monitors.filter(m => m.type === 'Http' || m.type === 'Https' || m.type === 'HttpCustom');
  console.log('='.repeat(60));
  console.log('Checkly ApiCheck Generator (stub)');
  console.log('='.repeat(60));
  console.log(`  HTTP-like monitors found: ${http.length}`);
  console.log(`  TODO: emit ApiCheck .check.ts files — see README's "What Gets Migrated" table`);
}

const __filename = fileURLToPath(import.meta.url);
if (typeof process.argv[1] === 'string' && path.resolve(__filename) === path.resolve(process.argv[1])) {
  main().catch(err => {
    console.error('ApiCheck generator failed:', err instanceof Error ? err.message : err);
    process.exit(1);
  });
}
