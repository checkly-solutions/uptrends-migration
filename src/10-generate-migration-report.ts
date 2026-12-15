/**
 * Step 10 — write the migration report and CSV mapping.
 *
 * Reads:
 *   exports/normalized-monitors.json
 *   exports/skipped-monitors.json
 *   exports/monitors.json         (optional, for original Uptrends counts)
 *   exports/checkpoints.json      (optional, for checkpoint → location mapping)
 *
 * Writes:
 *   migration-report.md
 *   migration-report.json
 *   migration-mapping.csv
 *
 * The report covers:
 *   - what was migrated, by Checkly check type, split public vs private
 *   - Uptrends checkpoint → Checkly location mapping
 *   - private locations that must be created in Checkly (and which checks need them)
 *   - what was NOT migrated (and why), plus partially-migrated features
 *   - credentials that should become Checkly secrets / environment variables
 *   - the migrator's own .env variables (set / unset)
 *   - concrete next steps
 */

import 'dotenv/config';
import { readFile, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { getExportsDir, getOutputRoot } from './shared/output-config.ts';
import { sanitizeFilename, uniqueLogicalId } from './shared/utils.ts';
import { shouldBeUrlMonitor } from './shared/http-routing.ts';
import type { NormalizedExportFile, NormalizedMonitor, SupportedMonitorType } from './shared/types.ts';

const CHECKLY_TYPES = [
  { key: 'SslMonitor', label: 'SSL Monitors', dir: 'ssl', srcPrefix: 'ssl' },
  { key: 'UrlMonitor', label: 'URL Monitors', dir: 'url', srcPrefix: 'url' },
  { key: 'ApiCheck', label: 'API Checks (HTTP + SOAP)', dir: 'api', srcPrefix: 'api' },
  { key: 'DnsMonitor', label: 'DNS Monitors', dir: 'dns', srcPrefix: 'dns' },
  { key: 'IcmpMonitor', label: 'ICMP Monitors', dir: 'icmp', srcPrefix: 'icmp' },
  { key: 'MultiStepCheck', label: 'Multi-Step Checks', dir: 'multistep', srcPrefix: 'msc' },
  { key: 'BrowserCheck', label: 'Browser Checks', dir: 'browser', srcPrefix: 'browser' },
] as const;

type ChecklyTypeKey = (typeof CHECKLY_TYPES)[number]['key'];

const SENSITIVE_HEADER =
  /^(authorization|proxy-authorization|cookie|x-api-key|api-key|apikey|x-auth-token|x-access-token|x-csrf-token|x-.*(token|secret|key))$/i;

interface MappingRow {
  uptrends_guid: string;
  uptrends_name: string;
  uptrends_type: string;
  checkly_logical_id: string;
  checkly_uuid: string;
  checkly_check_type: string;
  uptrends_checkpoints: string;
  checkly_locations: string;
  filename: string;
  status: 'migrated' | 'skipped' | 'scaffold';
  reason: string;
}

interface Credential {
  guid: string;
  name: string;
  checklyType: string;
  locationType: 'public' | 'private';
  kind: string;
  where: string;
  suggestedKey: string;
}

interface Checkpoint {
  CheckpointId: number;
  Code: string;
  Name: string;
  IsPrivate?: boolean;
  RegionCode?: string;
}

interface MigrationReport {
  generatedAt: string;
  account: string;
  source: string;
  totals: {
    uptrendsExported: number;
    normalized: number;
    skipped: number;
    byChecklyType: Record<ChecklyTypeKey, { public: number; private: number }>;
    scaffoldCount: number;
  };
  checkpointMap: Array<{ checkpointId: number; uptrendsName: string; checklyLocation?: string; isPrivate: boolean }>;
  privateLocationSlugs: Array<{ slug: string; checksUsing: Array<{ guid: string; name: string }> }>;
  skipped: Array<{ guid: string; name: string; type: string; reason: string }>;
  scaffolds: Array<{ guid: string; name: string; reason: string }>;
  credentials: Credential[];
  envVars: Array<{ key: string; required: boolean; purpose: string; set: boolean }>;
  mappingRows: MappingRow[];
}

function md(text: string | undefined): string {
  return (text ?? '').replace(/\|/g, '\\|').replace(/\n/g, ' ');
}

function csvEscape(value: string | undefined): string {
  if (value == null) return '';
  const s = String(value);
  if (/[",\n]/.test(s)) return `"${s.replace(/"/g, '""')}"`;
  return s;
}

function suggestedSecretKey(guid: string, suffix: string): string {
  const short = guid.replace(/-/g, '').slice(-8).toUpperCase();
  return `UPTRENDS_${short}_${suffix}`.toUpperCase().replace(/[^A-Z0-9_]/g, '_');
}

/**
 * Narrow the Checkly target type for a given normalized monitor. Must stay
 * in lock-step with the step-04* generator routing — change one, change the
 * other.
 */
export function checklyTypeFor(monitor: NormalizedMonitor): ChecklyTypeKey | 'Unsupported' {
  const type: SupportedMonitorType | 'Unsupported' = monitor.type as SupportedMonitorType | 'Unsupported';
  switch (type) {
    case 'Certificate':
      return 'SslMonitor';
    case 'Http':
    case 'Https':
    case 'HttpCustom':
      return shouldBeUrlMonitor(monitor) ? 'UrlMonitor' : 'ApiCheck';
    case 'WebserviceHttp':
    case 'WebserviceHttps':
      return 'ApiCheck';
    case 'Dns':
      return 'DnsMonitor';
    case 'Ping':
      return 'IcmpMonitor';
    case 'MultiStepApi':
      return 'MultiStepCheck';
    case 'Transaction':
    case 'RealBrowserCheck':
    case 'FullPageCheck':
      return 'BrowserCheck';
    default:
      return 'Unsupported';
  }
}

/** The file slug/dir follows the per-generator rules; keep both in one place. */
function fileLocation(
  checklyType: ChecklyTypeKey,
  srcType: string,
  lt: 'public' | 'private',
): { dir: string; subdir: string } {
  switch (checklyType) {
    case 'ApiCheck':
      // Webservice (SOAP) lands in soap/, regular HTTP in api/.
      if (srcType === 'WebserviceHttp' || srcType === 'WebserviceHttps') {
        return { dir: 'soap', subdir: `__checks__/soap/${lt}` };
      }
      return { dir: 'api', subdir: `__checks__/api/${lt}` };
    case 'UrlMonitor':
      return { dir: 'url', subdir: `__checks__/url/${lt}` };
    case 'SslMonitor':
      return { dir: 'ssl', subdir: `__checks__/ssl/${lt}` };
    case 'DnsMonitor':
      return { dir: 'dns', subdir: `__checks__/dns/${lt}` };
    case 'IcmpMonitor':
      return { dir: 'icmp', subdir: `__checks__/icmp/${lt}` };
    case 'MultiStepCheck':
      return { dir: 'multistep', subdir: `__checks__/multistep/${lt}` };
    case 'BrowserCheck':
      return { dir: 'browser', subdir: `__checks__/browser/${lt}` };
  }
}

function logicalIdFor(checklyType: ChecklyTypeKey, srcType: string, monitor: NormalizedMonitor): string {
  switch (checklyType) {
    case 'SslMonitor':
      return uniqueLogicalId('ssl', monitor.name, monitor.guid);
    case 'UrlMonitor':
      return uniqueLogicalId('url', monitor.name, monitor.guid);
    case 'ApiCheck':
      if (srcType === 'WebserviceHttp' || srcType === 'WebserviceHttps') {
        return uniqueLogicalId('soap', monitor.name, monitor.guid);
      }
      return uniqueLogicalId('api', monitor.name, monitor.guid);
    case 'DnsMonitor':
      return uniqueLogicalId('dns', monitor.name, monitor.guid);
    case 'IcmpMonitor':
      return uniqueLogicalId('icmp', monitor.name, monitor.guid);
    case 'MultiStepCheck':
      return uniqueLogicalId('msc', monitor.name, monitor.guid);
    case 'BrowserCheck':
      // Transaction scaffold → tx-, RealBrowserCheck → rbc-, FullPageCheck → fpc-.
      if (srcType === 'Transaction') return uniqueLogicalId('tx', monitor.name, monitor.guid);
      if (srcType === 'FullPageCheck') return uniqueLogicalId('fpc', monitor.name, monitor.guid);
      return uniqueLogicalId('rbc', monitor.name, monitor.guid);
  }
}

function buildMappingRow(monitor: NormalizedMonitor): MappingRow {
  const checklyType = checklyTypeFor(monitor);
  const lt: 'public' | 'private' = monitor.privateLocations.length > 0 ? 'private' : 'public';
  const slug = sanitizeFilename(monitor.name, monitor.guid);

  if (checklyType === 'Unsupported') {
    return {
      uptrends_guid: monitor.guid,
      uptrends_name: monitor.name,
      uptrends_type: monitor.rawType,
      checkly_logical_id: '',
      checkly_uuid: '',
      checkly_check_type: 'Unsupported',
      uptrends_checkpoints: (monitor.originalCheckpoints ?? []).join('|'),
      checkly_locations: '',
      filename: '',
      status: 'skipped',
      reason: 'No Checkly equivalent — see the skipped-monitors.json export.',
    };
  }

  const { subdir } = fileLocation(checklyType, monitor.rawType, lt);
  const isScaffold = monitor.rawType === 'Transaction';
  return {
    uptrends_guid: monitor.guid,
    uptrends_name: monitor.name,
    uptrends_type: monitor.rawType,
    checkly_logical_id: logicalIdFor(checklyType, monitor.rawType, monitor),
    checkly_uuid: 'FILL_AFTER_DEPLOY',
    checkly_check_type: checklyType,
    uptrends_checkpoints: (monitor.originalCheckpoints ?? []).join('|'),
    checkly_locations: (lt === 'private' ? monitor.privateLocations : monitor.locations).join('|'),
    filename: `${subdir}/${slug}.check.ts`,
    status: isScaffold ? 'scaffold' : 'migrated',
    reason: isScaffold
      ? 'Transaction scaffold — Playwright spec needs manual translation before activation.'
      : '',
  };
}

function collectCredentials(monitors: NormalizedMonitor[]): Credential[] {
  const out: Credential[] = [];
  for (const monitor of monitors) {
    const checklyType = checklyTypeFor(monitor);
    if (checklyType === 'Unsupported') continue;
    const lt: 'public' | 'private' = monitor.privateLocations.length > 0 ? 'private' : 'public';
    const base = { guid: monitor.guid, name: monitor.name, checklyType, locationType: lt };
    const raw = monitor.raw;
    const user = typeof raw.UserName === 'string' ? raw.UserName.trim() : '';
    const authType = typeof raw.AuthenticationType === 'string' ? raw.AuthenticationType.toLowerCase() : '';
    if (user.length > 0 || (authType === 'basic' && typeof raw.Password === 'string' && raw.Password.trim())) {
      out.push({
        ...base,
        kind: 'Basic auth password',
        where: 'request.basicAuth',
        suggestedKey: suggestedSecretKey(monitor.guid, 'PASSWORD'),
      });
    }
    const headers = Array.isArray(raw.RequestHeaders) ? raw.RequestHeaders : [];
    for (const header of headers) {
      if (!header?.Name) continue;
      if (SENSITIVE_HEADER.test(header.Name)) {
        out.push({
          ...base,
          kind: `Header \`${header.Name}\``,
          where: 'request.headers',
          suggestedKey: suggestedSecretKey(monitor.guid, header.Name.replace(/-/g, '_')),
        });
      }
    }
  }
  return out;
}

const ENV_VARS: Array<{ key: string; required: boolean; purpose: string }> = [
  { key: 'UPTRENDS_USERNAME', required: true, purpose: 'Uptrends API username (v4 Basic auth)' },
  { key: 'UPTRENDS_PASSWORD', required: true, purpose: 'Uptrends API password / API key' },
  { key: 'CHECKLY_ACCOUNT_NAME', required: true, purpose: 'Output folder name: checkly-migrated/<name>/' },
  { key: 'CHECKLY_API_KEY', required: false, purpose: 'Deploy the generated project with the Checkly CLI' },
  { key: 'CHECKLY_HTTP_PROJECT_NAME', required: false, purpose: 'Split HTTP checks into a standalone project' },
  { key: 'CHECKLY_SSL_PROJECT_NAME', required: false, purpose: 'Split SSL monitors into a standalone project' },
  { key: 'CHECKLY_DNS_PROJECT_NAME', required: false, purpose: 'Split DNS monitors into a standalone project' },
  { key: 'CHECKLY_ICMP_PROJECT_NAME', required: false, purpose: 'Split ICMP monitors into a standalone project' },
  { key: 'CHECKLY_SOAP_PROJECT_NAME', required: false, purpose: 'Split SOAP ApiChecks into a standalone project' },
  { key: 'CHECKLY_MULTISTEP_PROJECT_NAME', required: false, purpose: 'Split MultiStepChecks into a standalone project' },
  { key: 'CHECKLY_BROWSER_PROJECT_NAME', required: false, purpose: 'Split BrowserChecks into a standalone project' },
];

function buildReport(
  normalized: NormalizedExportFile,
  rawTotal: number,
  checkpoints: Checkpoint[],
  accountName: string,
): MigrationReport {
  const byChecklyType: Record<ChecklyTypeKey, { public: number; private: number }> = {
    SslMonitor: { public: 0, private: 0 },
    UrlMonitor: { public: 0, private: 0 },
    ApiCheck: { public: 0, private: 0 },
    DnsMonitor: { public: 0, private: 0 },
    IcmpMonitor: { public: 0, private: 0 },
    MultiStepCheck: { public: 0, private: 0 },
    BrowserCheck: { public: 0, private: 0 },
  };

  const privateUsage = new Map<string, Array<{ guid: string; name: string }>>();
  const mappingRows: MappingRow[] = [];
  const scaffolds: Array<{ guid: string; name: string; reason: string }> = [];
  let scaffoldCount = 0;

  for (const monitor of normalized.monitors) {
    const row = buildMappingRow(monitor);
    mappingRows.push(row);
    const checklyType = checklyTypeFor(monitor);
    if (checklyType === 'Unsupported') continue;
    const lt: 'public' | 'private' = monitor.privateLocations.length > 0 ? 'private' : 'public';
    byChecklyType[checklyType][lt]++;
    if (lt === 'private') {
      for (const slug of monitor.privateLocations) {
        if (!privateUsage.has(slug)) privateUsage.set(slug, []);
        privateUsage.get(slug)!.push({ guid: monitor.guid, name: monitor.name });
      }
    }
    if (monitor.rawType === 'Transaction') {
      scaffoldCount++;
      scaffolds.push({
        guid: monitor.guid,
        name: monitor.name,
        reason:
          'Transaction DSL has no automatic Playwright translation — scaffold emitted with activated: false.',
      });
    }
  }

  // Also sweep skipped monitors that referenced a private checkpoint so the
  // operator sees them in the private-locations list even though they were
  // not migrated.
  for (const skip of normalized.skipped) {
    mappingRows.push({
      uptrends_guid: skip.guid,
      uptrends_name: skip.name,
      uptrends_type: skip.type,
      checkly_logical_id: '',
      checkly_uuid: '',
      checkly_check_type: 'Unsupported',
      uptrends_checkpoints: '',
      checkly_locations: '',
      filename: '',
      status: 'skipped',
      reason: skip.reason,
    });
  }

  const checkpointMap = checkpoints.map((cp) => ({
    checkpointId: cp.CheckpointId,
    uptrendsName: cp.Name,
    isPrivate: Boolean(cp.IsPrivate),
  }));

  return {
    generatedAt: new Date().toISOString(),
    account: accountName,
    source: 'Uptrends v4 REST API',
    totals: {
      uptrendsExported: rawTotal,
      normalized: normalized.count,
      skipped: normalized.skipped.length,
      byChecklyType,
      scaffoldCount,
    },
    checkpointMap,
    privateLocationSlugs: Array.from(privateUsage.entries()).map(([slug, checks]) => ({
      slug,
      checksUsing: checks,
    })),
    skipped: normalized.skipped,
    scaffolds,
    credentials: collectCredentials(normalized.monitors),
    envVars: ENV_VARS.map((entry) => ({ ...entry, set: Boolean(process.env[entry.key]?.trim()) })),
    mappingRows,
  };
}

function renderMarkdown(report: MigrationReport): string {
  const lines: string[] = [];
  const p = (s = '') => lines.push(s);

  p(`# Uptrends → Checkly Migration Report`);
  p('');
  p(`- **Generated:** ${report.generatedAt}`);
  p(`- **Account:** \`${report.account}\``);
  p(`- **Source:** ${report.source}`);
  p('');
  p(`## Totals`);
  p('');
  p(`- Uptrends monitors exported: **${report.totals.uptrendsExported}**`);
  p(`- Normalized (have a Checkly mapping): **${report.totals.normalized}**`);
  p(`- Skipped (no Checkly equivalent): **${report.totals.skipped}**`);
  if (report.totals.scaffoldCount > 0) {
    p(`- Transaction scaffolds (need manual Playwright work): **${report.totals.scaffoldCount}**`);
  }
  p('');
  p(`## What Migrated, By Checkly Type`);
  p('');
  p('| Checkly type | Public | Private | Total | Output path |');
  p('|---|---:|---:|---:|---|');
  for (const t of CHECKLY_TYPES) {
    const v = report.totals.byChecklyType[t.key];
    const total = v.public + v.private;
    if (total === 0) continue;
    p(`| ${t.label} | ${v.public} | ${v.private} | ${total} | \`__checks__/${t.dir}/{public,private}/\` |`);
  }
  p('');
  if (report.privateLocationSlugs.length > 0) {
    p(`## Private Locations Needed`);
    p('');
    p(
      'Every slug below has to exist as a Private Location in Checkly before deploying. Create each one in the Checkly UI, download the API key, and set it on the agent fleet pointed at the checkpoint.',
    );
    p('');
    p('| Private location slug | Checks using it |');
    p('|---|---:|');
    for (const entry of report.privateLocationSlugs) {
      p(`| \`${entry.slug}\` | ${entry.checksUsing.length} |`);
    }
    p('');
  }
  if (report.checkpointMap.length > 0) {
    p(`## Uptrends Checkpoint → Checkly Location`);
    p('');
    p('| Checkpoint ID | Uptrends name | Private? |');
    p('|---:|---|---|');
    for (const cp of report.checkpointMap) {
      p(`| ${cp.checkpointId} | ${md(cp.uptrendsName)} | ${cp.isPrivate ? 'yes' : 'no'} |`);
    }
    p('');
  }
  if (report.skipped.length > 0) {
    p(`## Not Migrated`);
    p('');
    p('| Uptrends GUID | Name | Type | Reason |');
    p('|---|---|---|---|');
    for (const s of report.skipped) {
      p(`| \`${s.guid}\` | ${md(s.name)} | ${md(s.type)} | ${md(s.reason)} |`);
    }
    p('');
  }
  if (report.scaffolds.length > 0) {
    p(`## Transaction Scaffolds (Manual Review)`);
    p('');
    p(
      'Each of these became a `BrowserCheck` wired to a spec stub that preserves the raw Uptrends transaction script as a comment. The checks come in with `activated: false` and a `manual-review` tag — flip them on after porting each step to Playwright.',
    );
    p('');
    p('| Uptrends GUID | Name |');
    p('|---|---|');
    for (const s of report.scaffolds) {
      p(`| \`${s.guid}\` | ${md(s.name)} |`);
    }
    p('');
  }
  if (report.credentials.length > 0) {
    p(`## Credentials To Promote To Checkly Secrets`);
    p('');
    p(
      'The migration keeps credentials inline so the generated project typechecks on first run. Move each row to a Checkly environment variable (secret) before deploying.',
    );
    p('');
    p('| GUID | Monitor | Checkly type | Kind | Suggested secret key |');
    p('|---|---|---|---|---|');
    for (const c of report.credentials) {
      p(`| \`${c.guid}\` | ${md(c.name)} | ${c.checklyType} | ${c.kind} | \`${c.suggestedKey}\` |`);
    }
    p('');
  }
  p(`## .env Variables`);
  p('');
  p('| Variable | Required | Set | Purpose |');
  p('|---|---|---|---|');
  for (const v of report.envVars) {
    p(`| \`${v.key}\` | ${v.required ? 'yes' : 'no'} | ${v.set ? 'yes' : 'no'} | ${v.purpose} |`);
  }
  p('');
  p(`## Next Steps`);
  p('');
  p('1. Review `migration-mapping.csv` for the per-check mapping and deploy filenames.');
  if (report.privateLocationSlugs.length > 0) {
    p('2. Create every Private Location slug listed above in Checkly before deploying.');
  }
  if (report.credentials.length > 0) {
    p('3. Move inline credentials to Checkly secrets using the suggested keys.');
  }
  if (report.scaffolds.length > 0) {
    p(
      '4. Port each Transaction scaffold spec to real Playwright actions, then flip the construct `activated: true`.',
    );
  }
  p('5. Run `cd checkly-migrated/<account>/ && npx checkly test` to dry-run, then `npx checkly deploy`.');
  p('');
  return lines.join('\n') + '\n';
}

function renderCsv(rows: MappingRow[]): string {
  const header = [
    'uptrends_guid',
    'uptrends_name',
    'uptrends_type',
    'checkly_logical_id',
    'checkly_uuid',
    'checkly_check_type',
    'uptrends_checkpoints',
    'checkly_locations',
    'filename',
    'status',
    'reason',
  ];
  const lines = [header.join(',')];
  for (const r of rows) {
    lines.push(
      header
        .map((col) => csvEscape(r[col as keyof MappingRow] as string))
        .join(','),
    );
  }
  return lines.join('\n') + '\n';
}

async function readJsonSafe<T>(filePath: string): Promise<T | null> {
  if (!existsSync(filePath)) return null;
  try {
    return JSON.parse(await readFile(filePath, 'utf-8')) as T;
  } catch (err) {
    console.warn(`  Warning: could not parse ${filePath}: ${err instanceof Error ? err.message : err}`);
    return null;
  }
}

async function main(): Promise<void> {
  const outputRoot = await getOutputRoot();
  const exportsDir = await getExportsDir();
  const normalized = await readJsonSafe<NormalizedExportFile>(path.join(exportsDir, 'normalized-monitors.json'));
  if (!normalized) {
    console.error('Missing normalized-monitors.json — run "npm run convert:api" first.');
    process.exit(1);
  }

  const rawExport = await readJsonSafe<{ count: number }>(path.join(exportsDir, 'monitors.json'));
  const checkpoints =
    (await readJsonSafe<Checkpoint[]>(path.join(exportsDir, 'checkpoints.json'))) ?? [];

  const accountName = path.basename(outputRoot);
  const report = buildReport(normalized, rawExport?.count ?? normalized.count, checkpoints, accountName);

  const markdown = renderMarkdown(report);
  const csv = renderCsv(report.mappingRows);

  await writeFile(path.join(outputRoot, 'migration-report.md'), markdown, 'utf-8');
  await writeFile(path.join(outputRoot, 'migration-report.json'), JSON.stringify(report, null, 2) + '\n', 'utf-8');
  await writeFile(path.join(outputRoot, 'migration-mapping.csv'), csv, 'utf-8');

  console.log('='.repeat(60));
  console.log('Migration Report');
  console.log('='.repeat(60));
  console.log(`  migration-report.md    ${report.totals.normalized} migrated, ${report.totals.skipped} skipped`);
  console.log(`  migration-report.json  full structured report`);
  console.log(`  migration-mapping.csv  ${report.mappingRows.length} rows`);
}

const __filename = fileURLToPath(import.meta.url);
if (typeof process.argv[1] === 'string' && path.resolve(__filename) === path.resolve(process.argv[1])) {
  main().catch((err) => {
    console.error('Migration report failed:', err instanceof Error ? err.message : err);
    process.exit(1);
  });
}
