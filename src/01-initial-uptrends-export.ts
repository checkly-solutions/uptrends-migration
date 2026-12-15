/**
 * Step 01: Export monitors + supporting metadata from Uptrends into JSON
 * files under <output>/exports/.
 *
 * Writes:
 *   - exports/monitors.json         (full monitor list, one entry per MonitorGuid)
 *   - exports/checkpoints.json      (public checkpoint directory)
 *   - exports/monitor-groups.json   (group definitions)
 *   - exports/operators.json        (alert recipients)
 *   - exports/export-summary.json   (counts + run metadata)
 *
 * Reads credentials from .env (UPTRENDS_USERNAME / UPTRENDS_PASSWORD).
 * No normalization happens here — downstream step 02 handles that so this
 * step stays idempotent and easy to replay from a cached JSON file.
 */

import 'dotenv/config';
import { writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { UptrendsClient, UptrendsAPIError } from './shared/uptrends-client.ts';
import { getExportsDir } from './shared/output-config.ts';
import { auditChecklyTypes, logAuditResult } from './shared/checkly-types-check.ts';
import type { UptrendsMonitor, MonitorExportFile } from './shared/types.ts';

interface ExportSummary {
  exportedAt: string;
  host: string;
  counts: {
    monitors: number;
    checkpoints: number;
    monitorGroups: number;
    operators: number;
    operatorGroups: number;
    integrations: number;
  };
  filters: {
    monitorGuids?: string[];
    monitorGroupGuids?: string[];
  };
}

async function main(): Promise<void> {
  const username = process.env.UPTRENDS_USERNAME?.trim();
  const password = process.env.UPTRENDS_PASSWORD?.trim();
  if (!username || !password) {
    console.error('Missing UPTRENDS_USERNAME or UPTRENDS_PASSWORD. Copy .env.example to .env and fill them in.');
    process.exit(1);
  }

  const monitorFilter = splitCsv(process.env.UPTRENDS_MONITOR_GUIDS);
  const groupFilter = splitCsv(process.env.UPTRENDS_MONITOR_GROUP_GUIDS);

  const client = new UptrendsClient({ username, password });
  const exportsDir = await getExportsDir();

  console.log('='.repeat(60));
  console.log('Uptrends Export');
  console.log('='.repeat(60));
  console.log(`Output: ${exportsDir}`);

  // Passive audit against Checkly's live construct list. Warns if Checkly
  // ships a construct this migrator does not know about. Never fatal.
  const audit = await auditChecklyTypes();
  logAuditResult(audit);

  // Monitors: either everything, or a filtered subset by MonitorGuid and/or group.
  console.log('\nFetching monitors...');
  const rawMonitors = await listMonitorsWithFilter(client, groupFilter);
  const filteredMonitors = monitorFilter.length > 0
    ? rawMonitors.filter((m: any) => monitorFilter.includes(m.MonitorGuid))
    : rawMonitors;

  // The list endpoint doesn't carry per-monitor settings on every account
  // tier, so hydrate each one with its full /Monitor/{guid} payload.
  console.log(`  listed ${rawMonitors.length} monitor(s); hydrating ${filteredMonitors.length}`);
  const hydrated: UptrendsMonitor[] = [];
  const errors: Array<{ guid: string; name: string; error: string }> = [];
  for (const [i, summary] of filteredMonitors.entries()) {
    const guid = (summary as any).MonitorGuid as string;
    const name = (summary as any).Name as string;
    try {
      const full = (await client.getMonitor(guid)) as UptrendsMonitor;
      hydrated.push(full);
    } catch (err) {
      const msg = err instanceof UptrendsAPIError ? err.message : String(err);
      errors.push({ guid, name, error: msg });
      console.error(`  [${i + 1}/${filteredMonitors.length}] failed ${guid} (${name}): ${msg}`);
    }
  }

  const monitorsFile: MonitorExportFile = {
    exportedAt: new Date().toISOString(),
    host: 'https://api.uptrends.com/v4',
    count: hydrated.length,
    monitors: hydrated,
  };
  await writeFile(path.join(exportsDir, 'monitors.json'), JSON.stringify(monitorsFile, null, 2) + '\n');
  if (errors.length > 0) {
    await writeFile(path.join(exportsDir, 'monitor-fetch-errors.json'), JSON.stringify(errors, null, 2) + '\n');
    console.log(`  wrote ${errors.length} fetch error(s) to monitor-fetch-errors.json`);
  }
  console.log(`  wrote ${hydrated.length} monitor(s) to monitors.json`);

  // Supporting metadata.
  console.log('\nFetching checkpoints...');
  const checkpoints = await client.listCheckpoints();
  await writeFile(path.join(exportsDir, 'checkpoints.json'), JSON.stringify(checkpoints, null, 2) + '\n');
  console.log(`  wrote ${checkpoints.length} checkpoint(s)`);

  console.log('\nFetching monitor groups...');
  const groups = await client.listMonitorGroups();
  await writeFile(path.join(exportsDir, 'monitor-groups.json'), JSON.stringify(groups, null, 2) + '\n');
  console.log(`  wrote ${groups.length} group(s)`);

  console.log('\nFetching operators (alert recipients)...');
  const operators = await client.listOperators();
  await writeFile(path.join(exportsDir, 'operators.json'), JSON.stringify(operators, null, 2) + '\n');
  console.log(`  wrote ${operators.length} operator(s)`);

  console.log('\nFetching operator groups...');
  const operatorGroups = await client.listOperatorGroups();
  await writeFile(
    path.join(exportsDir, 'operator-groups.json'),
    JSON.stringify(operatorGroups, null, 2) + '\n',
  );
  console.log(`  wrote ${operatorGroups.length} operator group(s)`);

  console.log('\nFetching integrations (slack / pagerduty / webhooks)...');
  const integrations = await client.listIntegrations();
  await writeFile(
    path.join(exportsDir, 'integrations.json'),
    JSON.stringify(integrations, null, 2) + '\n',
  );
  console.log(`  wrote ${integrations.length} integration(s)`);

  const summary: ExportSummary = {
    exportedAt: new Date().toISOString(),
    host: 'https://api.uptrends.com/v4',
    counts: {
      monitors: hydrated.length,
      checkpoints: checkpoints.length,
      monitorGroups: groups.length,
      operators: operators.length,
      operatorGroups: operatorGroups.length,
      integrations: integrations.length,
    },
    filters: {
      monitorGuids: monitorFilter.length > 0 ? monitorFilter : undefined,
      monitorGroupGuids: groupFilter.length > 0 ? groupFilter : undefined,
    },
  };
  await writeFile(path.join(exportsDir, 'export-summary.json'), JSON.stringify(summary, null, 2) + '\n');

  console.log('\nExport complete.');
  console.log(`Next: npm run convert:api`);
}

async function listMonitorsWithFilter(client: UptrendsClient, groupGuids: string[]): Promise<unknown[]> {
  if (groupGuids.length === 0) return client.listMonitors();
  const seen = new Set<string>();
  const merged: unknown[] = [];
  for (const groupGuid of groupGuids) {
    const members = await client.listMonitors({ groupGuid });
    for (const m of members) {
      const guid = (m as any).MonitorGuid;
      if (guid && !seen.has(guid)) {
        seen.add(guid);
        merged.push(m);
      }
    }
  }
  return merged;
}

function splitCsv(raw: string | undefined): string[] {
  return (raw ?? '')
    .split(',')
    .map(s => s.trim())
    .filter(Boolean);
}

// ESM main-guard: only run when executed directly.
const __filename = fileURLToPath(import.meta.url);
if (typeof process.argv[1] === 'string' && path.resolve(__filename) === path.resolve(process.argv[1])) {
  main().catch(err => {
    console.error('Export failed:', err instanceof Error ? err.message : err);
    process.exit(1);
  });
}
