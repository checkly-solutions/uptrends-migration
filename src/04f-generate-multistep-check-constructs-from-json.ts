/**
 * Step 04f: Emit Checkly MultiStepCheck constructs for Uptrends MultiStepApi
 * monitors.
 *
 * Reads:
 *   exports/normalized-monitors.json  (filters type === 'MultiStepApi')
 *
 * Writes:
 *   __checks__/multistep/{public,private}/<slug>.check.ts       (the construct)
 *   __checks__/multistep/{public,private}/<slug>.spec.ts        (the Playwright spec)
 *   __checks__/multistep/{public,private}/index.ts
 *
 * Uptrends MsaSteps[] → Playwright request fixture calls:
 *   StepUrl                               → request.<method>(url, { ... })
 *   StepRequestMethod (default GET)       → .get / .post / .put / .patch / .delete
 *   StepRequestHeaders[]                  → headers: { ... }
 *   StepRequestBody                       → data: ...      (JSON when parseable, else raw)
 *   StepExpectedHttpStatusCode            → expect(response.status()).toBe(N)
 *
 * The emitted spec uses Checkly's request fixture (@checkly/playwright-test).
 * MultiStepCheck carries no HTTP of its own, so inter-step state (variables,
 * JSONPath captures) has to be wired by the operator — the spec includes
 * TODO markers showing where they go.
 *
 * Supports CHECKLY_MULTISTEP_PROJECT_NAME for standalone project output.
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
const SUPPORTED_METHODS = new Set(['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD']);

interface MsaStep {
  StepUrl?: string;
  StepRequestMethod?: string;
  StepRequestHeaders?: Array<{ Name: string; Value: string }>;
  StepRequestBody?: string;
  StepExpectedHttpStatusCode?: number | string;
  StepName?: string;
  [extraKey: string]: unknown;
}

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

function methodCall(method: string): string {
  const upper = method.toUpperCase();
  if (SUPPORTED_METHODS.has(upper)) return upper === 'DELETE' ? 'delete' : upper.toLowerCase();
  return 'fetch';
}

function tryJson(body: string): unknown | null {
  try {
    return JSON.parse(body);
  } catch {
    return null;
  }
}

export function renderStep(step: MsaStep, index: number): string {
  const lines: string[] = [];
  const stepName = step.StepName ? ` — ${step.StepName}` : '';
  lines.push(`  // Step ${index + 1}${stepName}`);
  const url = (step.StepUrl ?? '').trim();
  if (!url) {
    lines.push(`  // WARNING: step ${index + 1} has no StepUrl and was skipped`);
    return lines.join('\n') + '\n';
  }
  const rawMethod = (step.StepRequestMethod ?? 'GET').toString().toUpperCase().trim();
  const method = methodCall(rawMethod);
  const headers = Array.isArray(step.StepRequestHeaders) ? step.StepRequestHeaders : [];
  const body = typeof step.StepRequestBody === 'string' ? step.StepRequestBody : '';
  const expected =
    typeof step.StepExpectedHttpStatusCode === 'number'
      ? step.StepExpectedHttpStatusCode
      : typeof step.StepExpectedHttpStatusCode === 'string'
        ? Number(step.StepExpectedHttpStatusCode) || null
        : null;

  const options: string[] = [];
  if (headers.length > 0) {
    const headerObj = headers
      .map((h) => `      "${escapeString(h.Name)}": "${escapeString(h.Value)}"`)
      .join(',\n');
    options.push(`    headers: {\n${headerObj}\n    },`);
  }
  if (body) {
    const parsed = tryJson(body);
    if (parsed !== null) {
      options.push(`    data: ${JSON.stringify(parsed)},`);
    } else {
      options.push(`    data: \`${body.replace(/`/g, '\\`').replace(/\$/g, '\\$')}\`,`);
    }
  }

  const stepVar = `step${index + 1}`;
  if (method === 'fetch') {
    lines.push(`  // WARNING: unrecognized method "${rawMethod}" — using request.fetch`);
    const fetchOpts = [`    method: "${escapeString(rawMethod)}",`, ...options];
    lines.push(`  const ${stepVar} = await request.fetch("${escapeString(url)}", {\n${fetchOpts.join('\n')}\n  });`);
  } else if (options.length > 0) {
    lines.push(
      `  const ${stepVar} = await request.${method}("${escapeString(url)}", {\n${options.join('\n')}\n  });`,
    );
  } else {
    lines.push(`  const ${stepVar} = await request.${method}("${escapeString(url)}");`);
  }

  if (expected !== null) {
    lines.push(`  expect(${stepVar}.status()).toBe(${expected});`);
  } else {
    lines.push(`  expect(${stepVar}.ok()).toBeTruthy();`);
  }
  lines.push(`  // TODO: capture JSONPath variables from Uptrends step ${index + 1} here if the source monitor used them`);
  lines.push('');
  return lines.join('\n');
}

export function generateMultiStepSpec(monitor: NormalizedMonitor): string {
  const steps: MsaStep[] = Array.isArray(monitor.raw.MsaSteps) ? (monitor.raw.MsaSteps as MsaStep[]) : [];
  const stepBlocks = steps.length > 0
    ? steps.map((s, i) => renderStep(s, i)).join('\n')
    : '  // WARNING: monitor has no MsaSteps array — add Playwright request calls manually\n';

  return `/**
 * Playwright spec generated from Uptrends MultiStepApi monitor: ${monitor.guid}
 *
 * Review markers in this file:
 *   - TODO comments show where Uptrends variable captures (JSONPath, regex)
 *     need to be wired by hand — Uptrends variables don't round-trip through
 *     the normalizer.
 */
import { test, expect } from "@checkly/playwright-test";

test("${escapeString(monitor.name)}", async ({ request }) => {
${stepBlocks}});
`;
}

export function generateMultiStepCheckCode(
  monitor: NormalizedMonitor,
  specFileName: string,
  opts: GenerateOptions = {},
): string {
  const logicalId = uniqueLogicalId('msc', monitor.name, monitor.guid);
  const { max, degraded } = deriveResponseTimes(monitor.raw);

  const alertChannelsImport = opts.withAlertChannels
    ? '\nimport { alertChannels } from "../../../default_resources/alertChannels";\n'
    : '';
  const alertChannelsProp = opts.withAlertChannels ? '  alertChannels,\n' : '';

  const tags = tsStringArray([
    `migration_check_id:${monitor.guid}`,
    'source:uptrends',
    'uptrends:multistepapi',
  ]);

  const privateLocationsLine = monitor.privateLocations.length > 0
    ? `\n  privateLocations: ${tsStringArray(monitor.privateLocations)},`
    : '';

  return `/**
 * Migrated from Uptrends MultiStepApi monitor: ${monitor.guid}
 */
import { MultiStepCheck, Frequency } from "checkly/constructs";${alertChannelsImport}
import * as path from "node:path";

new MultiStepCheck("${logicalId}", {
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

  const standaloneProjectName = (process.env.CHECKLY_MULTISTEP_PROJECT_NAME ?? '').trim();
  const standalone = standaloneProjectName.length > 0;
  const destRoot = standalone
    ? path.join('./checkly-migrated', standaloneProjectName)
    : sourceRoot;

  const data = JSON.parse(await readFile(inputFile, 'utf-8')) as NormalizedExportFile;
  const msaMonitors = data.monitors.filter((m) => m.type === 'MultiStepApi');

  console.log('='.repeat(60));
  console.log('Checkly MultiStepCheck Generator');
  console.log('='.repeat(60));
  console.log(standalone ? `Mode: standalone project (${destRoot})` : `Mode: inline (${destRoot})`);
  console.log(`MultiStepApi monitors: ${msaMonitors.length}`);

  if (msaMonitors.length === 0) {
    console.log('Nothing to generate.');
    return;
  }

  for (const lt of ['public', 'private'] as const) {
    await mkdir(path.join(destRoot, '__checks__', 'multistep', lt), { recursive: true });
  }

  const indexExports: Record<'public' | 'private', string[]> = { public: [], private: [] };
  const seen = new Set<string>();
  let errorCount = 0;

  for (const monitor of msaMonitors) {
    try {
      const lt: 'public' | 'private' = monitor.privateLocations.length > 0 ? 'private' : 'public';
      let slug = sanitizeFilename(monitor.name, monitor.guid);
      if (seen.has(slug)) slug = `${slug}-${monitor.guid.slice(-8)}`;
      seen.add(slug);
      const specFileName = `${slug}.spec.ts`;
      const spec = generateMultiStepSpec(monitor);
      const construct = generateMultiStepCheckCode(monitor, specFileName, {
        withAlertChannels: standalone,
      });
      await writeFile(path.join(destRoot, '__checks__', 'multistep', lt, specFileName), spec, 'utf-8');
      await writeFile(
        path.join(destRoot, '__checks__', 'multistep', lt, `${slug}.check.ts`),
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
    await writeFile(path.join(destRoot, '__checks__', 'multistep', lt, 'index.ts'), body, 'utf-8');
  }

  console.log(
    `MultiStepCheck: ${indexExports.public.length + indexExports.private.length} ` +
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
    console.error('MultiStepCheck generator failed:', err instanceof Error ? err.message : err);
    process.exit(1);
  });
}
