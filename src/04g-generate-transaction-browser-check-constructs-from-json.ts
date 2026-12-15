/**
 * Step 04g: Emit Checkly BrowserCheck constructs for Uptrends Transaction
 * monitors (recorded or scripted multi-step browser flows).
 *
 * Reads:
 *   exports/normalized-monitors.json  (filters type === 'Transaction')
 *
 * Writes:
 *   __checks__/browser/{public,private}/<slug>.check.ts      (the construct)
 *   __checks__/browser/{public,private}/<slug>.spec.ts       (the Playwright spec stub)
 *   __checks__/browser/{public,private}/index.ts
 *
 * Uptrends' Transaction script is a proprietary step DSL that doesn't have a
 * clean 1:1 translation to Playwright. This generator produces a scaffold:
 *   - BrowserCheck wired to the spec file
 *   - Playwright spec with the start URL (when the normalizer could find one),
 *     the raw transaction script preserved as a comment block for operator
 *     reference, and a MANUAL-REVIEW banner so the Checkly operator knows
 *     the flow still needs human translation
 *
 * The migration report (step 12 equivalent, planned) will flag each
 * Transaction monitor so operators can prioritize the manual work.
 *
 * Supports CHECKLY_BROWSER_PROJECT_NAME for standalone project output.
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
import type { NormalizedExportFile, NormalizedMonitor } from './shared/types.ts';

interface GenerateOptions {
  withAlertChannels?: boolean;
}

const HARD_RESPONSE_TIME_CEILING_MS = 60000;
const DEFAULT_HARD_RESPONSE_TIME_MS = 30000;

function deriveResponseTimes(raw: { LoadTimeLimit1?: number | null; LoadTimeLimit2?: number | null }): {
  max: number;
  degraded: number;
} {
  const limit1 = typeof raw.LoadTimeLimit1 === 'number' && raw.LoadTimeLimit1 > 0 ? raw.LoadTimeLimit1 : null;
  const limit2 = typeof raw.LoadTimeLimit2 === 'number' && raw.LoadTimeLimit2 > 0 ? raw.LoadTimeLimit2 : null;
  const hardRaw = limit2 ?? limit1 ?? DEFAULT_HARD_RESPONSE_TIME_MS;
  const softRaw = limit1 ?? Math.floor(hardRaw * 0.8);
  const max = Math.min(hardRaw, HARD_RESPONSE_TIME_CEILING_MS);
  const degraded = Math.min(softRaw, Math.max(1, max - 1));
  return { max, degraded };
}

/**
 * Pull a start URL out of the transaction script. Transaction scripts carry a
 * "Navigate" step as the first action in nearly every real monitor — grab it
 * with a minimal JSON probe so the generated spec can at least reach the
 * landing page while the operator fills in the rest.
 */
export function deriveStartUrl(monitor: NormalizedMonitor): string | null {
  const raw = monitor.raw;
  if (typeof raw.Url === 'string' && raw.Url.trim()) return raw.Url.trim();
  const script = typeof raw.TransactionStepValue === 'string' ? raw.TransactionStepValue : null;
  if (!script) return null;
  // Pattern-match "navigate to <https://...>" or JSON `"url": "https://..."` entries.
  const jsonMatch = script.match(/"url"\s*:\s*"([^"]+)"/i);
  if (jsonMatch) return jsonMatch[1];
  const navMatch = script.match(/navigate[^"]*"([^"]+)"/i);
  if (navMatch) return navMatch[1];
  const urlMatch = script.match(/https?:\/\/[^\s"']+/i);
  return urlMatch ? urlMatch[0] : null;
}

export function generateTransactionSpec(monitor: NormalizedMonitor): string {
  const startUrl = deriveStartUrl(monitor);
  const raw = monitor.raw;
  const scriptRef =
    typeof raw.TransactionStepValue === 'string'
      ? raw.TransactionStepValue
      : Array.isArray(raw.MsaSteps)
        ? JSON.stringify(raw.MsaSteps, null, 2)
        : '(no transaction script available on the monitor payload)';

  const scriptComment = scriptRef
    .split('\n')
    .map((line) => ` *   ${line}`)
    .join('\n');

  const navigationLine = startUrl
    ? `  await page.goto("${escapeString(startUrl)}");`
    : `  // TODO: replace with the start URL — the normalizer could not infer one.\n  // await page.goto("https://example.com");`;

  return `/**
 * Playwright spec scaffold for Uptrends Transaction monitor: ${monitor.guid}
 *
 * !! MANUAL REVIEW REQUIRED !!
 *   Uptrends' transaction DSL does not round-trip to Playwright. The source
 *   steps are preserved below for operator reference. Replace the TODOs in
 *   the test body with real Playwright actions before activating this check.
 *
 * Source transaction script:
${scriptComment}
 */
import { test, expect } from "@playwright/test";

test("${escapeString(monitor.name)}", async ({ page }) => {
${navigationLine}
  // TODO: port each Uptrends step to Playwright:
  //   - Click         → await page.click("selector")
  //   - Type          → await page.fill("selector", "value")
  //   - Select        → await page.selectOption("selector", "value")
  //   - Assert text   → await expect(page.locator("selector")).toHaveText("value")
  //   - Navigate      → await page.goto("url")
  //   - Wait          → await page.waitForLoadState("networkidle")

  // TODO: remove once the scaffold is replaced with real steps.
  expect(page).toBeTruthy();
});
`;
}

export function generateBrowserCheckCode(
  monitor: NormalizedMonitor,
  specFileName: string,
  opts: GenerateOptions = {},
): string {
  const logicalId = uniqueLogicalId('tx', monitor.name, monitor.guid);
  const { max, degraded } = deriveResponseTimes(monitor.raw);

  const alertChannelsImport = opts.withAlertChannels
    ? '\nimport { alertChannels } from "../../../default_resources/alertChannels";\n'
    : '';
  const alertChannelsProp = opts.withAlertChannels ? '  alertChannels,\n' : '';

  const tags = tsStringArray([
    `migration_check_id:${monitor.guid}`,
    'source:uptrends',
    'uptrends:transaction',
    'manual-review',
  ]);

  const privateLocationsLine = monitor.privateLocations.length > 0
    ? `\n  privateLocations: ${tsStringArray(monitor.privateLocations)},`
    : '';

  return `/**
 * Migrated from Uptrends Transaction monitor: ${monitor.guid}
 *
 * BrowserCheck scaffold — the Playwright spec needs manual porting from
 * Uptrends' transaction DSL before this check is activated.
 */
import { BrowserCheck, Frequency } from "checkly/constructs";${alertChannelsImport}
import * as path from "node:path";

new BrowserCheck("${logicalId}", {
  name: "${escapeString(monitor.name)}",
  tags: ${tags},
  frequency: Frequency.${convertFrequency(monitor.checkIntervalMinutes)},
  locations: ${tsStringArray(monitor.locations)},${privateLocationsLine}
  degradedResponseTime: ${degraded},
  maxResponseTime: ${max},
  activated: false, // scaffold — flip to \`${monitor.isActive}\` once the spec is ported
  muted: ${!monitor.generateAlert},
  code: {
    entrypoint: path.join(__dirname, "${specFileName}"),
  },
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

  const standaloneProjectName = (process.env.CHECKLY_BROWSER_PROJECT_NAME ?? '').trim();
  const standalone = standaloneProjectName.length > 0;
  const destRoot = standalone
    ? path.join('./checkly-migrated', standaloneProjectName)
    : sourceRoot;

  const data = JSON.parse(await readFile(inputFile, 'utf-8')) as NormalizedExportFile;
  const txMonitors = data.monitors.filter((m) => m.type === 'Transaction');

  console.log('='.repeat(60));
  console.log('Checkly BrowserCheck Generator (Transaction scaffold)');
  console.log('='.repeat(60));
  console.log(standalone ? `Mode: standalone project (${destRoot})` : `Mode: inline (${destRoot})`);
  console.log(`Transaction monitors: ${txMonitors.length}`);

  if (txMonitors.length === 0) {
    console.log('Nothing to generate.');
    return;
  }

  for (const lt of ['public', 'private'] as const) {
    await mkdir(path.join(destRoot, '__checks__', 'browser', lt), { recursive: true });
  }

  const indexExports: Record<'public' | 'private', string[]> = { public: [], private: [] };
  const seen = new Set<string>();
  let errorCount = 0;

  for (const monitor of txMonitors) {
    try {
      const lt: 'public' | 'private' = monitor.privateLocations.length > 0 ? 'private' : 'public';
      let slug = sanitizeFilename(monitor.name, monitor.guid);
      if (seen.has(slug)) slug = `${slug}-${monitor.guid.slice(-8)}`;
      seen.add(slug);
      const specFileName = `${slug}.spec.ts`;
      const spec = generateTransactionSpec(monitor);
      const construct = generateBrowserCheckCode(monitor, specFileName, {
        withAlertChannels: standalone,
      });
      await writeFile(path.join(destRoot, '__checks__', 'browser', lt, specFileName), spec, 'utf-8');
      await writeFile(
        path.join(destRoot, '__checks__', 'browser', lt, `${slug}.check.ts`),
        construct,
        'utf-8',
      );
      indexExports[lt].push(`export * from "./${slug}.check";`);
    } catch (err) {
      errorCount++;
      console.error(`  failed ${monitor.guid}: ${err instanceof Error ? err.message : err}`);
    }
  }

  for (const lt of ['public', 'private'] as const) {
    const body = indexExports[lt].length ? indexExports[lt].join('\n') + '\n' : 'export {};\n';
    await writeFile(path.join(destRoot, '__checks__', 'browser', lt, 'index.ts'), body, 'utf-8');
  }

  console.log(
    `BrowserCheck (Transaction): ${indexExports.public.length + indexExports.private.length} ` +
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
    console.error('Transaction BrowserCheck generator failed:', err instanceof Error ? err.message : err);
    process.exit(1);
  });
}
