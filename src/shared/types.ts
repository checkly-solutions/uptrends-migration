/**
 * Uptrends API shapes, pared down to what the migrator actually reads.
 *
 * Source: https://api.uptrends.com/v4/swagger/v1/swagger.json
 *
 * Fields that we don't consume yet are intentionally left as `any` or
 * `unknown`. When a new generator starts reading a field, promote it to a
 * narrow type here rather than typing it inline in the generator — keeps
 * the Uptrends payload shape documented in one place.
 */

/**
 * Uptrends monitor types we have mappings for. The real API surface is
 * wider (Smtp, Pop3, Imap, MsSql, etc. — see Uptrends docs); unlisted
 * types get routed to the "skipped" bucket by step 02.
 */
export type SupportedMonitorType =
  | 'Http'
  | 'Https'
  | 'HttpCustom'
  | 'Certificate'
  | 'Dns'
  | 'Ping'
  | 'WebserviceHttp'
  | 'WebserviceHttps'
  | 'Transaction'
  | 'MultiStepApi'
  | 'RealBrowserCheck'
  | 'FullPageCheck';

/**
 * Minimal shape of the raw monitor object returned by GET /v4/Monitor
 * and GET /v4/Monitor/{guid}. Uptrends camel-cases its JSON keys.
 */
export interface UptrendsMonitor {
  MonitorGuid: string;
  Name: string;
  MonitorType: string;
  IsActive: boolean;
  GenerateAlert: boolean;
  CheckInterval: number;
  Mode?: string;
  NativeAlerting?: string;
  Notes?: string | null;

  // HTTP / Https fields
  Url?: string | null;
  HttpMethod?: string | null;
  RequestBody?: string | null;
  RequestHeaders?: Array<{ Name: string; Value: string }> | null;
  UserAgent?: string | null;
  UserName?: string | null;
  Password?: string | null;
  AuthenticationType?: string | null;
  IpVersion?: string | null;
  TlsVersion?: string | null;

  // Certificate fields
  CertificateExpirationWarningDays?: number | null;
  CertificateName?: string | null;
  CertificateOrganization?: string | null;
  CertificateOrganizationalUnit?: string | null;
  CertificateSerialNumber?: string | null;
  CertificateFingerprint?: string | null;
  CertificateIssuerName?: string | null;
  CertificateIssuerCompanyName?: string | null;
  CertificateIssuerOrganizationalUnit?: string | null;

  // DNS fields
  DnsQuery?: string | null;
  DnsServer?: string | null;
  DnsTestValue?: string | null;
  DnsExpectedResult?: string | null;
  DnsLookupType?: string | null;

  // Ping / TCP-style target fields (Uptrends uses NetworkAddress here, but
  // some tenant payloads duplicate the value into Url; both are checked).
  NetworkAddress?: string | null;

  // Thresholds
  LoadTimeLimit1?: number | null;
  LoadTimeLimit2?: number | null;

  // Multi-step / transaction
  MsaSteps?: unknown[] | null;
  TransactionStepValue?: string | null;

  // Monitor group / location references — returned as separate list endpoints
  MonitorGroups?: string[];
  SelectedCheckpoints?: {
    Checkpoints?: number[];
    Regions?: number[];
  };

  // Catch-all — keep extra fields around so the migration report can quote
  // them without losing fidelity, without forcing us to type every column.
  [extraKey: string]: unknown;
}

/**
 * Shape of the normalized monitor that step 02 writes out. Downstream
 * generators read this, NOT the raw Uptrends payload, so splitting /
 * enrichment logic (public vs private locations, resolved checkpoint
 * names, etc.) belongs in step 02 — keep this shape stable.
 */
export interface NormalizedMonitor {
  guid: string;
  name: string;
  type: SupportedMonitorType | 'Unsupported';
  rawType: string;
  isActive: boolean;
  generateAlert: boolean;
  checkIntervalMinutes: number;
  mode?: string;
  notes?: string | null;

  // Pre-split locations for the downstream public/private routing.
  locations: string[];
  privateLocations: string[];
  originalCheckpoints: number[];

  // The raw monitor, retained for generators that need Uptrends-specific
  // fields the normalizer hasn't promoted to a typed field yet.
  raw: UptrendsMonitor;
}

/** File shape written by step 01 and read by step 02 / downstream steps. */
export interface MonitorExportFile {
  exportedAt: string;
  host: string;
  count: number;
  monitors: UptrendsMonitor[];
}

/* ---------- alerting shapes ---------- */

/**
 * Minimal shape of an Uptrends Operator (an individual notification target).
 * The real payload carries many more fields; the migrator only reads the
 * ones that map to a Checkly alert channel.
 */
export interface UptrendsOperator {
  OperatorGuid: string;
  Name?: string;
  FirstName?: string;
  LastName?: string;
  Email?: string | null;
  MobilePhone?: string | null;
  SmsCountryCode?: string | null;
  [extraKey: string]: unknown;
}

/** Minimal shape of an Uptrends OperatorGroup (a bag of operators + integrations). */
export interface UptrendsOperatorGroup {
  OperatorGroupGuid: string;
  Name?: string;
  OperatorGuids?: string[];
  IntegrationGuids?: string[];
  [extraKey: string]: unknown;
}

/** Minimal shape of an Uptrends Integration (external hook: slack, pagerduty, ...). */
export interface UptrendsIntegration {
  IntegrationGuid: string;
  Name?: string;
  IntegrationType?: string;
  Url?: string | null;
  [extraKey: string]: unknown;
}

/** One generated Checkly alert channel (consumed by step 09). */
export interface AlertChannelSpec {
  varName: string;
  logicalId: string;
  kind: 'email' | 'sms' | 'slack' | 'pagerduty' | 'opsgenie' | 'msteams' | 'webhook';
  address?: string;
  phoneNumber?: string;
  url?: string;
  /** Opaque source: operator guid for email/sms; integration guid otherwise. */
  sourceGuid: string;
  sourceName?: string;
  /** Monitors that subscribe to this channel. */
  monitorGuids: string[];
  /** True when the migration couldn't infer the service type (needs operator review). */
  placeholder: boolean;
  /** Warnings surfaced while building the spec. */
  warnings: string[];
}

export interface AlertPlan {
  generatedAt: string;
  channels: AlertChannelSpec[];
  /** Per-monitor list of channel var names it should subscribe to. */
  monitorSubscriptions: Array<{ guid: string; name: string; channelVars: string[] }>;
  /** Operator groups that resolved to zero channels (warn in the report). */
  unresolvedGroups: Array<{ guid: string; name: string; reason: string }>;
  warnings: string[];
}

/** File shape written by step 02 and read by downstream generators. */
export interface NormalizedExportFile {
  convertedAt: string;
  count: number;
  monitors: NormalizedMonitor[];
  skipped: Array<{ guid: string; name: string; type: string; reason: string }>;
}
