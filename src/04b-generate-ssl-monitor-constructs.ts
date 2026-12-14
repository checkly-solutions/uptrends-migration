/**
 * Step 04b: Emit Checkly SslMonitor constructs for Uptrends Certificate monitors.
 *
 * Uptrends Certificate monitor → Checkly SslMonitor mapping:
 *   raw.Url (host or https:// URL)            → request.hostname + request.port
 *   raw.CertificateExpirationWarningDays      → sslConfig.alertDaysBeforeExpiry + hard
 *                                                SslAssertionBuilder.certificate('daysUntilExpiry').greaterThan(N)
 *   raw.CertificateName / Organization /
 *   OrganizationalUnit / IssuerName / ...     → SslAssertionBuilder.certificate('subjectCN'|'issuerCN').contains(...)
 *   raw.CertificateFingerprint                → SslAssertionBuilder.certificate('fingerprintSha256').equals(...)
 *                                                (dropped with a warning when it isn't a sha256 hex string)
 *   raw.CheckInterval (minutes)               → frequency
 *   raw.IsActive                              → activated
 *   raw.GenerateAlert === false               → muted: true
 *   normalized.locations / privateLocations   → locations / privateLocations
 *
 * Supports inline (default) and standalone output modes. Set
 * CHECKLY_SSL_PROJECT_NAME=<slug> to write a self-contained Checkly project
 * at ./checkly-migrated/<slug>/ instead of inlining under the main migration.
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

const SHA256_HEX = /^[0-9a-f]{64}$/i;

export function generateSslMonitorCode(monitor: NormalizedMonitor, opts: GenerateOptions = {}): string {
  const { hostname, port, warnings } = parseHost(monitor.raw.Url ?? '');
  if (!hostname) {
    throw new Error(`Uptrends Certificate monitor ${monitor.guid} has no usable Url — cannot emit SslMonitor`);
  }

  const logicalId = uniqueLogicalId('ssl', monitor.name, monitor.guid);
  const expiryDays = typeof monitor.raw.CertificateExpirationWarningDays === 'number' && monitor.raw.CertificateExpirationWarningDays > 0
    ? Math.floor(monitor.raw.CertificateExpirationWarningDays)
    : null;

  const sslConfigLines: string[] = [];
  if (expiryDays !== null) {
    sslConfigLines.push(`    alertDaysBeforeExpiry: ${expiryDays},`);
  }

  const assertions: string[] = [];
  if (expiryDays !== null) {
    assertions.push(`    SslAssertionBuilder.certificate('daysUntilExpiry').greaterThan(${expiryDays}),`);
  }

  const subjectName = monitor.raw.CertificateName;
  if (subjectName) {
    assertions.push(`    SslAssertionBuilder.certificate('subjectCN').contains("${escapeString(subjectName)}"),`);
  }
  const issuerName = monitor.raw.CertificateIssuerName;
  if (issuerName) {
    assertions.push(`    SslAssertionBuilder.certificate('issuerCN').contains("${escapeString(issuerName)}"),`);
  }
  const fingerprint = monitor.raw.CertificateFingerprint;
  if (fingerprint) {
    const clean = fingerprint.replace(/[:\s]/g, '');
    if (SHA256_HEX.test(clean)) {
      assertions.push(`    SslAssertionBuilder.certificate('fingerprintSha256').equals("${clean.toLowerCase()}"),`);
    } else {
      warnings.push(`Dropped non-SHA256 CertificateFingerprint on ${monitor.guid}: Checkly only supports SHA256 pinning`);
    }
  }

  const sslConfigBlock = sslConfigLines.length > 0
    ? `  sslConfig: {\n${sslConfigLines.join('\n')}\n  },\n`
    : '';
  const assertionsBody = assertions.length > 0
    ? `  assertions: [\n${assertions.join('\n')}\n  ],`
    : `  assertions: [],`;

  const alertChannelsImport = opts.withAlertChannels
    ? '\nimport { alertChannels } from "../../../default_resources/alertChannels";\n'
    : '';
  const alertChannelsProp = opts.withAlertChannels ? '  alertChannels,\n' : '';

  const tags = tsStringArray([
    `migration_check_id:${monitor.guid}`,
    'source:uptrends',
    'uptrends-certificate',
  ]);

  const privateLocationsLine = monitor.privateLocations.length > 0
    ? `\n  privateLocations: ${tsStringArray(monitor.privateLocations)},`
    : '';

  return `/**
 * Migrated from Uptrends Certificate monitor: ${monitor.guid}
${warnings.map(w => ` * WARNING: ${w}`).join('\n')}${warnings.length > 0 ? '\n' : ''} */
import {
  SslMonitor,
  SslAssertionBuilder,
  Frequency,
} from "checkly/constructs";${alertChannelsImport}

new SslMonitor("${logicalId}", {
  name: "${escapeString(monitor.name)}",
  tags: ${tags},
  request: {
    hostname: "${escapeString(hostname)}",
    port: ${port},
  },
${sslConfigBlock}${assertionsBody}
  frequency: Frequency.${convertFrequency(monitor.checkIntervalMinutes)},
  locations: ${tsStringArray(monitor.locations)},${privateLocationsLine}
  activated: ${monitor.isActive}, // Uptrends IsActive (inactive monitors preserve activated: false)
  muted: ${!monitor.generateAlert},
${alertChannelsProp}});
`;
}

/**
 * Pull hostname + port out of an Uptrends Certificate monitor's Url field.
 * SslMonitor's hostname must be a bare host (no scheme, no path); port
 * defaults to 443 when the source URL omits it.
 */
export function parseHost(raw: string): { hostname: string; port: number; warnings: string[] } {
  const warnings: string[] = [];
  const trimmed = (raw ?? '').trim();
  if (!trimmed) return { hostname: '', port: 443, warnings };

  const withScheme = /^[a-z]+:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
  try {
    const u = new URL(withScheme);
    const port = u.port ? Number(u.port) : 443;
    if (!Number.isInteger(port) || port < 1 || port > 65535) {
      warnings.push(`Invalid port '${u.port}' in Certificate monitor Url — fell back to 443`);
      return { hostname: u.hostname, port: 443, warnings };
    }
    return { hostname: u.hostname, port, warnings };
  } catch {
    warnings.push(`Could not parse Certificate monitor Url "${raw}" — taking hostname verbatim`);
    return {
      hostname: trimmed.replace(/^[a-z]+:\/\//i, '').replace(/\/.*$/, ''),
      port: 443,
      warnings,
    };
  }
}

async function main(): Promise<void> {
  const sourceRoot = await getOutputRoot();
  const exportsDir = await getExportsDir();
  const inputFile = path.join(exportsDir, 'normalized-monitors.json');
  if (!existsSync(inputFile)) {
    console.error(`Missing ${inputFile} — run "npm run convert:api" first.`);
    process.exit(1);
  }

  const standaloneProjectName = process.env.CHECKLY_SSL_PROJECT_NAME?.trim() || '';
  const standalone = standaloneProjectName.length > 0;
  const destRoot = standalone
    ? path.join('./checkly-migrated', standaloneProjectName)
    : sourceRoot;
  const outDirPublic = path.join(destRoot, '__checks__', 'ssl', 'public');
  const outDirPrivate = path.join(destRoot, '__checks__', 'ssl', 'private');

  const data = JSON.parse(await readFile(inputFile, 'utf-8')) as NormalizedExportFile;
  const certMonitors = data.monitors.filter(m => m.type === 'Certificate');
  if (certMonitors.length === 0) {
    console.log('No Uptrends Certificate monitors in the export — nothing to generate.');
    return;
  }

  console.log('='.repeat(60));
  console.log('Checkly SslMonitor Generator');
  console.log('='.repeat(60));
  console.log(standalone ? `Mode: standalone project (${destRoot})` : `Mode: inline (${destRoot})`);
  console.log(`Monitors: ${certMonitors.length}`);

  let errorCount = 0;
  for (const monitor of certMonitors) {
    try {
      const isPrivate = monitor.privateLocations.length > 0;
      const targetDir = isPrivate ? outDirPrivate : outDirPublic;
      await mkdir(targetDir, { recursive: true });
      const code = generateSslMonitorCode(monitor, { withAlertChannels: standalone });
      const filename = `${sanitizeFilename(monitor.name, monitor.guid)}.check.ts`;
      await writeFile(path.join(targetDir, filename), code, 'utf-8');
    } catch (err) {
      errorCount++;
      console.error(`  failed ${monitor.guid}: ${err instanceof Error ? err.message : err}`);
    }
  }

  console.log(`\nGenerated ${certMonitors.length - errorCount} SslMonitor file(s), ${errorCount} error(s)`);
  if (errorCount > 0) process.exit(1);
}

const __filename = fileURLToPath(import.meta.url);
if (typeof process.argv[1] === 'string' && path.resolve(__filename) === path.resolve(process.argv[1])) {
  main().catch(err => {
    console.error('SSL generator failed:', err instanceof Error ? err.message : err);
    process.exit(1);
  });
}
