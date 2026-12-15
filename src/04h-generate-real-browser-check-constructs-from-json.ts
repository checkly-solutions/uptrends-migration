/**
 * Step 04h: Emit Checkly BrowserCheck constructs for Uptrends
 * RealBrowserCheck and FullPageCheck monitors.
 *
 * Reads:
 *   exports/normalized-monitors.json  (filters type === 'RealBrowserCheck' | 'FullPageCheck')
 *
 * Writes:
 *   __checks__/browser/{public,private}/<slug>.check.ts      (the construct)
 *   __checks__/browser/{public,private}/<slug>.spec.ts       (the Playwright spec)
 *   __checks__/browser/{public,private}/index.ts
 *
 * Mapping (both monitor types land on BrowserCheck; the spec shape differs):
 *
 *   Url                      → page.goto(Url)
 *   LoadTimeLimit1 / 2       → degraded / maxResponseTime
 *   normalized.locations     → locations
 *   normalized.privateLocations → privateLocations
 *   IsActive                 → activated
 *   !GenerateAlert           → muted
 *
 * RealBrowserCheck: a single-URL browser visit plus optional smoke assertion.
 *   The emitted spec hits the URL and asserts the response status is < 400.
 *
 * FullPageCheck: a full-page load with performance focus.
 *   The emitted spec hits the URL with `waitUntil: 'load'` so Checkly's
 *   baseline capture matches Uptrends' "full page" semantics. A TODO
 *   placeholder points to where Lighthouse / Web Vitals assertions can be
 *   added once the operator decides which metrics matter.
 *
 * Supports CHECKLY_BROWSER_PROJECT_NAME for standalone output (shared with
 * the Transaction generator — they both target __checks__/browser/).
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

export function generateRealBrowserSpec(monitor: NormalizedMonitor): string {
  const url = (monitor.raw.Url ?? '').trim();
  if (!url) {
    throw new Error(`Uptrends ${monitor.rawType} monitor ${monitor.guid} has no Url — cannot emit BrowserCheck`);
  }

  return `/**
 * Playwright spec generated from Uptrends RealBrowserCheck monitor: ${monitor.guid}
 *
 * Uptrends RealBrowserCheck is a single-URL browser visit with HTTP-level
 * success criteria. The migrated spec hits the URL and asserts the response
 * was successful. Extend with page-level assertions (page.locator(...),
 * expect(page).toHaveTitle(...)) as needed.
 */
import { test, expect } from "@playwright/test";

test("${escapeString(monitor.name)}", async ({ page }) => {
  const response = await page.goto("${escapeString(url)}");
  expect(response, "navigation returned no response").toBeTruthy();
  expect(response!.status(), \`status \${response!.status()}\`).toBeLessThan(400);
});
`;
}

export function generateFullPageSpec(monitor: NormalizedMonitor): string {
  const url = (monitor.raw.Url ?? '').trim();
  if (!url) {
    throw new Error(`Uptrends ${monitor.rawType} monitor ${monitor.guid} has no Url — cannot emit BrowserCheck`);
  }

  return `/**
 * Playwright spec generated from Uptrends FullPageCheck monitor: ${monitor.guid}
 *
 * Uptrends FullPageCheck captures full-page load timings. Checkly's
 * BrowserCheck captures baseline timings on every run; this spec waits for
 * the full load event so the capture matches Uptrends' semantics. Add
 * Lighthouse / Web Vitals assertions below if the source monitor enforced
 * specific metric thresholds.
 */
import { test, expect } from "@playwright/test";

test("${escapeString(monitor.name)}", async ({ page }) => {
  const response = await page.goto("${escapeString(url)}", { waitUntil: "load" });
  expect(response, "navigation returned no response").toBeTruthy();
  expect(response!.status(), \`status \${response!.status()}\`).toBeLessThan(400);
  await page.waitForLoadState("networkidle");
  // TODO: add Web Vitals or Lighthouse assertions here if the Uptrends monitor
  //       enforced specific thresholds on LCP / FCP / CLS / full-page load.
});
`;
}

export function generateBrowserCheckCode(
  monitor: NormalizedMonitor,
  specFileName: string,
  opts: GenerateOptions = {},
): string {
  const kind = monitor.type === 'FullPageCheck' ? 'fpc' : 'rbc';
  const logicalId = uniqueLogicalId(kind, monitor.name, monitor.guid);
  const { max, degraded } = deriveResponseTimes(monitor.raw);

  const alertChannelsImport = opts.withAlertChannels
    ? '\nimport { alertChannels } from "../../../default_resources/alertChannels";\n'
    : '';
  const alertChannelsProp = opts.withAlertChannels ? '  alertChannels,\n' : '';

  const tags = tsStringArray([
    `migration_check_id:${monitor.guid}`,
    'source:uptrends',
    `uptrends:${monitor.rawType.toLowerCase()}`,
  ]);

  const privateLocationsLine = monitor.privateLocations.length > 0
    ? `\n  privateLocations: ${tsStringArray(monitor.privateLocations)},`
    : '';

  return `/**
 * Migrated from Uptrends ${monitor.rawType} monitor: ${monitor.guid}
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
  activated: ${monitor.isActive},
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
  const browserMonitors = data.monitors.filter(
    (m) => m.type === 'RealBrowserCheck' || m.type === 'FullPageCheck',
  );

  console.log('='.repeat(60));
  console.log('Checkly BrowserCheck Generator (RealBrowser / FullPage)');
  console.log('='.repeat(60));
  console.log(standalone ? `Mode: standalone project (${destRoot})` : `Mode: inline (${destRoot})`);
  console.log(`RealBrowser / FullPage monitors: ${browserMonitors.length}`);

  if (browserMonitors.length === 0) {
    console.log('Nothing to generate.');
    return;
  }

  for (const lt of ['public', 'private'] as const) {
    await mkdir(path.join(destRoot, '__checks__', 'browser', lt), { recursive: true });
  }

  const indexExports: Record<'public' | 'private', string[]> = { public: [], private: [] };
  const seen = new Set<string>();
  let errorCount = 0;
  const counts = { realBrowser: 0, fullPage: 0 };

  for (const monitor of browserMonitors) {
    try {
      const lt: 'public' | 'private' = monitor.privateLocations.length > 0 ? 'private' : 'public';
      let slug = sanitizeFilename(monitor.name, monitor.guid);
      if (seen.has(slug)) slug = `${slug}-${monitor.guid.slice(-8)}`;
      seen.add(slug);
      const specFileName = `${slug}.spec.ts`;
      const spec =
        monitor.type === 'FullPageCheck'
          ? generateFullPageSpec(monitor)
          : generateRealBrowserSpec(monitor);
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
      if (monitor.type === 'FullPageCheck') counts.fullPage++;
      else counts.realBrowser++;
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
    `RealBrowserCheck: ${counts.realBrowser}, FullPageCheck: ${counts.fullPage} ` +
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
    console.error('RealBrowserCheck generator failed:', err instanceof Error ? err.message : err);
    process.exit(1);
  });
}
