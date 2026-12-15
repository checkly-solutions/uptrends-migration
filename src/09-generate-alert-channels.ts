/**
 * Step 09 — build the alert plan and emit default_resources/alertChannels.ts.
 *
 * Reads:
 *   exports/operators.json
 *   exports/operator-groups.json
 *   exports/integrations.json         (optional — some tiers don't expose it)
 *   exports/monitors.json             (for the monitor → operator-group map)
 *
 * Writes:
 *   default_resources/alertChannels.ts
 *   exports/alert-plan.json
 *   exports/alert-channel-mapping.json
 *
 * Each unique notification target (an operator's email, an operator's phone,
 * or an integration endpoint) becomes one Checkly AlertChannel. Monitors
 * then subscribe to the channels that their OperatorGroupGuids resolve to.
 *
 * Right now the generators in step 04* subscribe the full channel list in
 * standalone-project mode and nothing in inline mode. alert-channel-mapping.json
 * is the per-monitor subscription list the operator pastes into each check
 * until the generators grow a per-monitor channel list (planned follow-up).
 *
 * Integrations whose IntegrationType the migrator doesn't recognize come out
 * as placeholder WebhookAlertChannels so the generated project still
 * typechecks; the report flags them for review.
 */

import 'dotenv/config';
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { getExportsDir, getOutputRoot } from './shared/output-config.ts';
import { escapeString } from './shared/utils.ts';
import type {
  AlertChannelSpec,
  AlertPlan,
  MonitorExportFile,
  UptrendsIntegration,
  UptrendsMonitor,
  UptrendsOperator,
  UptrendsOperatorGroup,
} from './shared/types.ts';

function sanitizeVarName(raw: string): string {
  const base = raw
    .replace(/[^a-zA-Z0-9]/g, '_')
    .replace(/^_+|_+$/g, '')
    .replace(/_+/g, '_');
  if (!base) return 'channel';
  if (/^[0-9]/.test(base)) return `channel_${base}`;
  return base;
}

function sanitizeLogicalId(raw: string): string {
  return raw
    .toLowerCase()
    .replace(/[^a-z0-9-]/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 64) || 'channel';
}

interface BuildInputs {
  operators: UptrendsOperator[];
  operatorGroups: UptrendsOperatorGroup[];
  integrations: UptrendsIntegration[];
  monitors: UptrendsMonitor[];
}

/**
 * Collect `OperatorGroupGuids` references from a monitor. Different Uptrends
 * payloads use slightly different field names, so check the usual suspects.
 */
export function extractOperatorGroupGuids(monitor: UptrendsMonitor): string[] {
  const candidates: unknown[] = [
    (monitor as { OperatorGroupGuids?: unknown }).OperatorGroupGuids,
    (monitor as { OperatorGroups?: unknown }).OperatorGroups,
    (monitor as { Alerting?: { OperatorGroupGuids?: unknown } }).Alerting?.OperatorGroupGuids,
  ];
  const out = new Set<string>();
  for (const candidate of candidates) {
    if (!Array.isArray(candidate)) continue;
    for (const entry of candidate) {
      if (typeof entry === 'string' && entry.length > 0) {
        out.add(entry);
      } else if (entry && typeof entry === 'object' && 'OperatorGroupGuid' in entry) {
        const guid = (entry as { OperatorGroupGuid?: unknown }).OperatorGroupGuid;
        if (typeof guid === 'string' && guid.length > 0) out.add(guid);
      }
    }
  }
  return Array.from(out);
}

function normalizeIntegrationType(raw: string | undefined | null): AlertChannelSpec['kind'] {
  const value = (raw ?? '').toLowerCase();
  if (value.includes('slack')) return 'slack';
  if (value.includes('pagerduty') || value.includes('pager-duty')) return 'pagerduty';
  if (value.includes('opsgenie')) return 'opsgenie';
  if (value.includes('teams') || value.includes('msteams')) return 'msteams';
  return 'webhook';
}

export function buildAlertPlan(inputs: BuildInputs): AlertPlan {
  const warnings: string[] = [];
  const operatorById = new Map(inputs.operators.map((op) => [op.OperatorGuid, op] as const));
  const integrationById = new Map(
    inputs.integrations.map((i) => [i.IntegrationGuid, i] as const),
  );
  const operatorGroupById = new Map(
    inputs.operatorGroups.map((g) => [g.OperatorGroupGuid, g] as const),
  );

  // Build a channel per unique target. The key dedupes same-target
  // operators / integrations across groups.
  const channels = new Map<string, AlertChannelSpec>();
  const usedVarNames = new Set<string>();

  function ensureUniqueVar(base: string): string {
    let candidate = sanitizeVarName(base);
    let suffix = 2;
    while (usedVarNames.has(candidate)) {
      candidate = `${sanitizeVarName(base)}_${suffix++}`;
    }
    usedVarNames.add(candidate);
    return candidate;
  }

  function addOperator(op: UptrendsOperator): string[] {
    const vars: string[] = [];
    const displayName = op.Name ?? [op.FirstName, op.LastName].filter(Boolean).join(' ') ?? op.OperatorGuid;
    if (op.Email) {
      const key = `email:${op.Email.toLowerCase()}`;
      let channel = channels.get(key);
      if (!channel) {
        const varName = ensureUniqueVar(`email_${displayName}`);
        channel = {
          varName,
          logicalId: sanitizeLogicalId(`email-${displayName}-${op.OperatorGuid}`),
          kind: 'email',
          address: op.Email,
          sourceGuid: op.OperatorGuid,
          sourceName: displayName,
          monitorGuids: [],
          placeholder: false,
          warnings: [],
        };
        channels.set(key, channel);
      }
      vars.push(channel.varName);
    }
    if (op.MobilePhone) {
      const country = (op.SmsCountryCode ?? '').trim();
      const number = op.MobilePhone.trim();
      const combined = country ? `+${country.replace(/^\+/, '')}${number}` : number;
      const key = `sms:${combined}`;
      let channel = channels.get(key);
      if (!channel) {
        const varName = ensureUniqueVar(`sms_${displayName}`);
        channel = {
          varName,
          logicalId: sanitizeLogicalId(`sms-${displayName}-${op.OperatorGuid}`),
          kind: 'sms',
          phoneNumber: combined,
          sourceGuid: op.OperatorGuid,
          sourceName: displayName,
          monitorGuids: [],
          placeholder: false,
          warnings: [],
        };
        channels.set(key, channel);
      }
      vars.push(channel.varName);
    }
    if (!op.Email && !op.MobilePhone) {
      warnings.push(`Operator ${displayName} (${op.OperatorGuid}) has no Email or MobilePhone; no channel emitted.`);
    }
    return vars;
  }

  function addIntegration(integration: UptrendsIntegration): string[] {
    const kind = normalizeIntegrationType(integration.IntegrationType);
    const placeholder = kind === 'webhook' && !integration.Url;
    const key = `int:${integration.IntegrationGuid}`;
    let channel = channels.get(key);
    if (!channel) {
      const varName = ensureUniqueVar(`${kind}_${integration.Name ?? integration.IntegrationGuid}`);
      channel = {
        varName,
        logicalId: sanitizeLogicalId(`${kind}-${integration.Name ?? integration.IntegrationGuid}`),
        kind,
        url: integration.Url ?? undefined,
        sourceGuid: integration.IntegrationGuid,
        sourceName: integration.Name,
        monitorGuids: [],
        placeholder,
        warnings: placeholder
          ? [`Integration ${integration.Name ?? integration.IntegrationGuid} has no Url — emitted as a placeholder WebhookAlertChannel; fill in before deploying.`]
          : [],
      };
      channels.set(key, channel);
    }
    return [channel.varName];
  }

  const monitorSubscriptions: AlertPlan['monitorSubscriptions'] = [];
  const unresolvedGroups: AlertPlan['unresolvedGroups'] = [];
  const seenUnresolved = new Set<string>();

  for (const monitor of inputs.monitors) {
    const groupGuids = extractOperatorGroupGuids(monitor);
    const channelVars: string[] = [];
    for (const groupGuid of groupGuids) {
      const group = operatorGroupById.get(groupGuid);
      if (!group) {
        if (!seenUnresolved.has(groupGuid)) {
          seenUnresolved.add(groupGuid);
          unresolvedGroups.push({
            guid: groupGuid,
            name: '(not in operator-groups.json)',
            reason: 'Monitor references an operator group that was not returned by /OperatorGroup.',
          });
        }
        continue;
      }
      for (const opGuid of group.OperatorGuids ?? []) {
        const op = operatorById.get(opGuid);
        if (!op) continue;
        const addedVars = addOperator(op);
        for (const v of addedVars) {
          if (!channelVars.includes(v)) channelVars.push(v);
          const channel = Array.from(channels.values()).find((c) => c.varName === v);
          if (channel && !channel.monitorGuids.includes(monitor.MonitorGuid)) {
            channel.monitorGuids.push(monitor.MonitorGuid);
          }
        }
      }
      for (const integrationGuid of group.IntegrationGuids ?? []) {
        const integration = integrationById.get(integrationGuid);
        if (!integration) continue;
        const addedVars = addIntegration(integration);
        for (const v of addedVars) {
          if (!channelVars.includes(v)) channelVars.push(v);
          const channel = Array.from(channels.values()).find((c) => c.varName === v);
          if (channel && !channel.monitorGuids.includes(monitor.MonitorGuid)) {
            channel.monitorGuids.push(monitor.MonitorGuid);
          }
        }
      }
    }
    monitorSubscriptions.push({
      guid: monitor.MonitorGuid,
      name: monitor.Name,
      channelVars,
    });
  }

  return {
    generatedAt: new Date().toISOString(),
    channels: Array.from(channels.values()).sort((a, b) => a.varName.localeCompare(b.varName)),
    monitorSubscriptions,
    unresolvedGroups,
    warnings,
  };
}

export function renderAlertChannelsTs(plan: AlertPlan): string {
  const constructImports = new Set<string>();
  const declarations: string[] = [];

  for (const channel of plan.channels) {
    switch (channel.kind) {
      case 'email':
        constructImports.add('EmailAlertChannel');
        declarations.push(
          `export const ${channel.varName} = new EmailAlertChannel("${channel.logicalId}", {
  address: "${escapeString(channel.address ?? '')}",
  sendRecovery: true,
  sendFailure: true,
  sendDegraded: false,
});`,
        );
        break;
      case 'sms':
        constructImports.add('SmsAlertChannel');
        declarations.push(
          `export const ${channel.varName} = new SmsAlertChannel("${channel.logicalId}", {
  phoneNumber: "${escapeString(channel.phoneNumber ?? '')}",
  sendRecovery: true,
  sendFailure: true,
});`,
        );
        break;
      case 'slack':
        constructImports.add('SlackAlertChannel');
        declarations.push(
          `export const ${channel.varName} = new SlackAlertChannel("${channel.logicalId}", {
  url: new URL("${escapeString(channel.url ?? 'https://hooks.slack.com/TODO')}"),
  channel: "#alerts",
  sendRecovery: true,
  sendFailure: true,
});`,
        );
        break;
      case 'pagerduty':
      case 'opsgenie':
      case 'msteams':
      case 'webhook':
      default:
        constructImports.add('WebhookAlertChannel');
        declarations.push(
          `export const ${channel.varName} = new WebhookAlertChannel("${channel.logicalId}", {
  // ${channel.kind.toUpperCase()} integration from Uptrends ${channel.sourceName ?? channel.sourceGuid}
  // ${channel.placeholder ? 'TODO: fill in the real webhook URL before deploying.' : 'Verify the webhook URL matches the Checkly payload shape.'}
  name: "${escapeString(channel.sourceName ?? channel.varName)}",
  url: new URL("${escapeString(channel.url ?? 'https://example.com/webhook/TODO')}"),
  method: "POST",
  sendRecovery: true,
  sendFailure: true,
});`,
        );
        break;
    }
  }

  const imports = Array.from(constructImports).sort().join(',\n  ');
  const varList = plan.channels.map((c) => `  ${c.varName}`).join(',\n');

  return `/**
 * Alert channels generated from Uptrends operators and integrations.
 * Generated by step 09 — do not edit by hand. Re-run \`npm run generate:alerts\`
 * after changing the Uptrends operator / operator-group / integration
 * configuration.
 *
 * Export: \`alertChannels\` is the full list; individual channels are also
 * exported by name so a check can subscribe to a subset.
 */
import {
${imports ? `  ${imports},\n` : ''}} from "checkly/constructs";

${declarations.join('\n\n')}

export const alertChannels = [
${varList}
];
`;
}

async function readJsonSafe<T>(filePath: string, fallback: T): Promise<T> {
  if (!existsSync(filePath)) return fallback;
  try {
    return JSON.parse(await readFile(filePath, 'utf-8')) as T;
  } catch (err) {
    console.warn(`  Warning: could not parse ${filePath}: ${err instanceof Error ? err.message : err}`);
    return fallback;
  }
}

async function main(): Promise<void> {
  const outputRoot = await getOutputRoot();
  const exportsDir = await getExportsDir();

  const operators = await readJsonSafe<UptrendsOperator[]>(path.join(exportsDir, 'operators.json'), []);
  const operatorGroups = await readJsonSafe<UptrendsOperatorGroup[]>(
    path.join(exportsDir, 'operator-groups.json'),
    [],
  );
  const integrations = await readJsonSafe<UptrendsIntegration[]>(
    path.join(exportsDir, 'integrations.json'),
    [],
  );
  const monitorsFile = await readJsonSafe<MonitorExportFile>(
    path.join(exportsDir, 'monitors.json'),
    { exportedAt: '', host: '', count: 0, monitors: [] },
  );

  console.log('='.repeat(60));
  console.log('Alert Channel Plan');
  console.log('='.repeat(60));
  console.log(`  operators:       ${operators.length}`);
  console.log(`  operator groups: ${operatorGroups.length}`);
  console.log(`  integrations:    ${integrations.length}`);
  console.log(`  monitors:        ${monitorsFile.monitors.length}`);

  const plan = buildAlertPlan({ operators, operatorGroups, integrations, monitors: monitorsFile.monitors });

  await mkdir(path.join(outputRoot, 'default_resources'), { recursive: true });
  const alertChannelsTs = renderAlertChannelsTs(plan);
  await writeFile(
    path.join(outputRoot, 'default_resources', 'alertChannels.ts'),
    alertChannelsTs,
    'utf-8',
  );

  const planFile = path.join(exportsDir, 'alert-plan.json');
  await writeFile(planFile, JSON.stringify(plan, null, 2) + '\n', 'utf-8');

  const mappingFile = path.join(exportsDir, 'alert-channel-mapping.json');
  await writeFile(mappingFile, JSON.stringify(plan.monitorSubscriptions, null, 2) + '\n', 'utf-8');

  const placeholderCount = plan.channels.filter((c) => c.placeholder).length;
  console.log('');
  console.log(`  channels emitted: ${plan.channels.length}`);
  if (placeholderCount > 0) {
    console.log(`  placeholder webhooks needing URLs: ${placeholderCount}`);
  }
  if (plan.unresolvedGroups.length > 0) {
    console.log(`  unresolved operator groups: ${plan.unresolvedGroups.length}`);
  }
  console.log(`  wrote default_resources/alertChannels.ts`);
  console.log(`  wrote exports/alert-plan.json`);
  console.log(`  wrote exports/alert-channel-mapping.json`);
}

const __filename = fileURLToPath(import.meta.url);
if (typeof process.argv[1] === 'string' && path.resolve(__filename) === path.resolve(process.argv[1])) {
  main().catch((err) => {
    console.error('Alert channel generation failed:', err instanceof Error ? err.message : err);
    process.exit(1);
  });
}
