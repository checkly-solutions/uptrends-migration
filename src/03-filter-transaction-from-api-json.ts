/**
 * Step 03: Split transaction / multi-step / browser monitors out of the
 * normalized monitor list so step 04 can focus on single-request HTTP
 * checks. Writes companion files back to exports/.
 *
 * Current behavior: pass-through filter. The multi-step and browser
 * generators (04d, 04e — not yet written) will read these files.
 */

import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { getExportsDir } from './shared/output-config.ts';
import type { NormalizedExportFile } from './shared/types.ts';

async function main(): Promise<void> {
  const exportsDir = await getExportsDir();
  const inputFile = path.join(exportsDir, 'normalized-monitors.json');
  const data = JSON.parse(await readFile(inputFile, 'utf-8')) as NormalizedExportFile;

  const transactional = data.monitors.filter(m => m.type === 'Transaction' || m.type === 'MultiStepApi');
  const browserChecks = data.monitors.filter(m => m.type === 'RealBrowserCheck' || m.type === 'FullPageCheck');
  const singleRequest = data.monitors.filter(
    m => m.type !== 'Transaction' && m.type !== 'MultiStepApi' && m.type !== 'RealBrowserCheck' && m.type !== 'FullPageCheck',
  );

  await writeFile(
    path.join(exportsDir, 'transaction-monitors.json'),
    JSON.stringify({ count: transactional.length, monitors: transactional }, null, 2) + '\n',
  );
  await writeFile(
    path.join(exportsDir, 'browser-monitors.json'),
    JSON.stringify({ count: browserChecks.length, monitors: browserChecks }, null, 2) + '\n',
  );
  await writeFile(
    path.join(exportsDir, 'single-request-monitors.json'),
    JSON.stringify({ count: singleRequest.length, monitors: singleRequest }, null, 2) + '\n',
  );

  console.log('='.repeat(60));
  console.log('Uptrends Monitor Partitioning');
  console.log('='.repeat(60));
  console.log(`  transaction / multi-step: ${transactional.length}`);
  console.log(`  browser / full-page:      ${browserChecks.length}`);
  console.log(`  single-request:           ${singleRequest.length}`);
}

const __filename = fileURLToPath(import.meta.url);
if (typeof process.argv[1] === 'string' && path.resolve(__filename) === path.resolve(process.argv[1])) {
  main().catch(err => {
    console.error('Partitioning failed:', err instanceof Error ? err.message : err);
    process.exit(1);
  });
}
