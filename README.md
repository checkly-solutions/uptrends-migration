# Uptrends → Checkly Migration Tool

Automated migration of Uptrends synthetic monitors (Certificate, DNS, HTTP, HTTPS, HttpCustom, Transaction, MultiStepApi, RealBrowserCheck) into deployment-ready Checkly CLI TypeScript constructs. Modeled on the Datadog → Checkly migrator.

> **Status:** `0.1` complete. Every supported Uptrends monitor type (HTTP, HTTPS, HttpCustom, Certificate, DNS, Ping, WebserviceHttp/Https, MultiStepApi, Transaction, RealBrowserCheck, FullPageCheck) has a generator, plus alert channels, migration report, and a tool-test suite. Transaction remains an operator-review scaffold because Uptrends' transaction DSL doesn't round-trip to Playwright.

## Quick Start

```bash
npm install
cp .env.example .env     # fill in UPTRENDS_USERNAME / UPTRENDS_PASSWORD / CHECKLY_ACCOUNT_NAME
npm run migrate:all      # runs export + convert + ssl generator end to end
```

The pipeline reads `CHECKLY_ACCOUNT_NAME` from `.env` (e.g. `acme`) and writes all output to `checkly-migrated/<account-name>/`, a self-contained Checkly project directory.

## Configuration

### Uptrends Credentials (Required)

```bash
UPTRENDS_USERNAME=you@acme.com
UPTRENDS_PASSWORD=your_uptrends_api_password
```

Generate under **Account → Security → API** in the Uptrends dashboard. Authentication is HTTP Basic (`Authorization: Basic ...`). Read access is enough for the migrator.

The Uptrends API free-tier cap is 60 requests/min; the client in `src/shared/uptrends-client.ts` throttles to ~200ms between calls, which stays well clear of the limit.

### Checkly Credentials

```bash
CHECKLY_API_KEY=cu_xxx
CHECKLY_ACCOUNT_ID=00000000-0000-0000-0000-000000000000
CHECKLY_ACCOUNT_NAME=acme
```

Only used by scripts inside the **generated** project (variable import, test, deploy). The migration pipeline itself needs only the Uptrends credentials.

### Optional Filters

```bash
UPTRENDS_MONITOR_GUIDS=aaa-111,bbb-222   # restrict export to these GUIDs
UPTRENDS_MONITOR_GROUP_GUIDS=ccc-333     # restrict to one or more groups
UPTRENDS_SKIP_INACTIVE=true              # drop inactive monitors (default: migrate as activated:false)
CHECKLY_SSL_PROJECT_NAME=acme-ssl        # split SSL into a standalone Checkly project
CHECKLY_DNS_PROJECT_NAME=acme-dns        # same, for DNS monitors
```

## What Gets Migrated

Uptrends ships 18 monitor types. Each row is the authoritative mapping to the best-fit Checkly construct.

### Uptrends source types → Checkly constructs

| Uptrends type | Checkly target | Status | Notes |
|---|---|---|---|
| `Http` / `Https` | **UrlMonitor** when GET with no custom headers / body / basic auth / match patterns, else **ApiCheck** | ✅ Implemented (step 04) | Routing lives in `src/shared/http-routing.ts`. Both paths carry `Url`, `IpVersion` → `ipFamily`, `LoadTimeLimit1`/`LoadTimeLimit2` → `degraded`/`maxResponseTime`, `ExpectedHttpStatusCode` → status assertion (default 200). ApiCheck additionally carries `HttpMethod`, `RequestHeaders`, `RequestBody` + inferred `bodyType`, `UserName`/`Password` → `basicAuth`. `TlsVersion` has no direct equivalent and is dropped with a warning. |
| `HttpCustom` | **ApiCheck** | ✅ Implemented (step 04) | Same mapping as Http; `MatchPatterns` / `PatternMatches` / similar response-content assertions become `AssertionBuilder.textBody().contains(...)`. |
| `Certificate` | **SslMonitor** | ✅ Implemented (step 04b) | `CertificateExpirationWarningDays` → `sslConfig.alertDaysBeforeExpiry` + hard `daysUntilExpiry > N` assertion. `CertificateName`, `CertificateIssuerName`, `CertificateFingerprint` (SHA256) → matching `SslAssertionBuilder.certificate(...)` assertions. |
| `Dns` | **DnsMonitor** | ✅ Implemented (step 04c) | `DnsQuery` → `request.query`, `DnsServer` → `request.nameServer`, `DnsExpectedResult` → `DnsAssertionBuilder.textAnswer().contains(...)`, `DnsLookupType` → `request.recordType` (A / AAAA / CNAME / MX / NS / PTR / SOA / SRV / TXT; unrecognized values default to A with a warning). `LoadTimeLimit1` / `LoadTimeLimit2` → `degraded` / `maxResponseTime`. |
| `Transaction` | **BrowserCheck** + Playwright spec scaffold | ⚠️ Scaffold (step 04g) | Uptrends' transaction DSL doesn't round-trip to Playwright, so the generator emits a BrowserCheck wired to a spec stub that preserves the raw source steps as a comment and starts with `page.goto(<inferred start URL>)`. Checks come in with `activated: false` and a `manual-review` tag until the operator ports each step to real Playwright actions. |
| `MultiStepApi` | **MultiStepCheck** | ✅ Implemented (step 04f) | Each `MsaSteps[]` entry becomes a `request.<method>(url, { headers, data })` call in a Playwright spec, followed by `expect(stepN.status()).toBe(<StepExpectedHttpStatusCode>)`. JSONPath variable captures don't round-trip and are flagged with `TODO` markers. |
| `RealBrowserCheck` | **BrowserCheck** + Playwright spec | ✅ Implemented (step 04h) | `Url` → `page.goto(url)` + status-less-than-400 assertion. Extend with `page.locator(...)` or `expect(page).toHaveTitle(...)` as needed. |
| `FullPageCheck` | **BrowserCheck** + Playwright spec | ✅ Implemented (step 04h) | `Url` → `page.goto(url, { waitUntil: "load" })` + `waitForLoadState("networkidle")` so Checkly's baseline capture matches Uptrends' "full page" semantics. `TODO` placeholder for Lighthouse / Web Vitals assertions when the source monitor enforced them. |
| `Ping` | **IcmpMonitor** | ✅ Implemented (step 04d) | `NetworkAddress` (or `Url` fallback) → `request.hostname` (scheme / path stripped); `IpVersion` → `ipFamily`. `LoadTimeLimit1` / `LoadTimeLimit2` → `degraded` / `maxResponseTime`. |
| `WebserviceHttp` / `WebserviceHttps` | **ApiCheck** | ✅ Implemented (step 04e) | SOAP endpoint migrated as an ApiCheck. `Url` → `request.url`, `HttpMethod` (default POST) → `request.method`, `RequestBody` (XML envelope) → `request.body` with `bodyType: "RAW"`, `RequestHeaders` merged with a `Content-Type: text/xml; charset=utf-8` default when the source didn't set one, `MatchPatterns` → `textBody().contains(...)` assertions on the XML response. |
| `Smtp` / `Pop3` / `Imap` | ❌ No Checkly equivalent | Documented | Checkly has no mail-protocol monitor construct. Listed in the migration report with the original Uptrends config preserved. |
| `MsSql` / `MySql` | ❌ No Checkly equivalent | Documented | Checkly has no database query monitor construct. |
| `Sftp` | ❌ No Checkly equivalent | Documented | Checkly has no SFTP monitor construct. |

### Checkly constructs with no Uptrends equivalent

| Checkly construct | Why not produced |
|---|---|
| `TcpMonitor` | Uptrends has no bare TCP monitor type. The Http / Https / HttpCustom types cover TCP-level connectivity for HTTP services, and database / mail types cover the ports that Uptrends monitors at the TCP layer. |
| `TracerouteMonitor` | Uptrends has no traceroute monitor type. |
| `GrpcMonitor` | Uptrends has no gRPC monitor type. |
| `HeartbeatMonitor` | Uptrends has no scheduled-job heartbeat monitor type. |
| `PlaywrightCheck` | Checkly-native multi-browser suite construct; no Uptrends source counterpart. Transaction / RealBrowserCheck / FullPageCheck all map to BrowserCheck. |
| `AgenticCheck` | Checkly-native AI-driven monitor; no Uptrends source counterpart. |

### Monitor-level fields that carry across

| Uptrends | Checkly | Notes |
|---|---|---|
| `IsActive` | `activated` | Handled by step 02 normalization. |
| `GenerateAlert` | `muted` | Done in SSL generator; propagate to other generators as they land. |
| Public checkpoints | Public locations | Narrow mapping table in step 02; unknown cities fall back to `us-east-1` and are flagged in the report. |
| Private checkpoints | Private locations | Slugified by checkpoint name; operator must pre-create matching Checkly private locations. |

### Runtime audit against Checkly's live construct list

Step 01 (`npm run export`) hits Checkly's official docs index (`/docs/llms.txt`) at startup and prints an audit line. If Checkly ships a construct that isn't in this migrator's known set (`src/shared/checkly-types-check.ts`), the exporter prints a `⚠` warning naming the new construct and pointing you here. The migration continues regardless — the audit is a passive signal, never a gate. Update `KNOWN_CHECKLY_TYPES` and `UPTRENDS_MIGRATOR_PRODUCES` in that file when you teach a new mapping.

Unsupported monitors (Smtp, Pop3, Imap, MsSql, MySql, Sftp) land in `exports/skipped-monitors.json` with the reason recorded for the migration report.

## Pipeline

```
01 export           Uptrends API → exports/monitors.json + checkpoints.json + ...
02 convert:api      exports/monitors.json → exports/normalized-monitors.json
03 filter-transaction  splits normalized monitors into single-request / transaction / browser partitions
04  http            single-request-monitors.json → __checks__/{url,api}/{public,private}/*.check.ts  ✅
04b ssl             normalized Certificate monitors → __checks__/ssl/{public,private}/*.check.ts  ✅
04c dns             normalized Dns monitors → __checks__/dns/{public,private}/*.check.ts  ✅
04d icmp            normalized Ping monitors → __checks__/icmp/{public,private}/*.check.ts  ✅
04e soap            normalized WebserviceHttp(s) monitors → __checks__/soap/{public,private}/*.check.ts  ✅
04f multistep       normalized MultiStepApi monitors → __checks__/multistep/{public,private}/*.check.ts + spec.ts  ✅
04g transaction     normalized Transaction monitors → __checks__/browser/{public,private}/*.check.ts + spec.ts  ⚠️ scaffold
04h realbrowser     normalized RealBrowserCheck / FullPageCheck monitors → __checks__/browser/{public,private}/*.check.ts + spec.ts  ✅
09  alerts          operators + operator-groups + integrations → default_resources/alertChannels.ts + alert-channel-mapping.json  ✅
10  report          normalized + skipped monitors → migration-report.md + .json + migration-mapping.csv  ✅
```

Every step is idempotent — once an earlier step's JSON exists in `exports/`, a later step can be rerun on its own.

## Repo Layout

```
src/
├── 01-initial-uptrends-export.ts        # Uptrends API → JSON files
├── 02-convert-uptrends-api-to-json.ts   # Normalize + split locations
├── 03-filter-transaction-from-api-json.ts
├── 04-generate-api-check-constructs-from-json.ts   # fully implemented (UrlMonitor + ApiCheck)
├── 04b-generate-ssl-monitor-constructs.ts          # fully implemented
├── 04c-generate-dns-monitor-constructs.ts          # fully implemented
├── 04d-generate-icmp-monitor-constructs.ts         # fully implemented
├── 04e-generate-webservice-api-check-constructs-from-json.ts  # fully implemented
├── 04f-generate-multistep-check-constructs-from-json.ts       # fully implemented
├── 04g-generate-transaction-browser-check-constructs-from-json.ts  # scaffold
├── 04h-generate-real-browser-check-constructs-from-json.ts         # fully implemented
├── 09-generate-alert-channels.ts                                    # fully implemented
├── 10-generate-migration-report.ts                                  # fully implemented
└── shared/
    ├── types.ts            # UptrendsMonitor + NormalizedMonitor shapes
    ├── output-config.ts    # account-name + output-root resolution
    ├── uptrends-client.ts  # fetch-based REST v4 client
    ├── http-routing.ts     # step 04 routing predicate (UrlMonitor vs ApiCheck)
    └── utils.ts            # convertFrequency, uniqueLogicalId, escapeString, ...

tool-tests/                                                          # node:test suite (npm run test:tool)
├── fixtures/sample-monitors.ts                                      # synthetic NormalizedMonitor fixtures
├── routing/http-routing.test.ts                                     # shouldBeUrlMonitor predicate
├── generation/*.test.ts                                             # per-generator structural assertions
└── report/migration-report.test.ts                                  # checklyTypeFor lock-step
```

## Roadmap

- **Per-monitor channel wiring in the generators** — step 09 writes `alert-channel-mapping.json` with per-monitor channel subscriptions, but the generators don't yet thread that per-check list into each `.check.ts`. Today `withAlertChannels: true` (standalone-project mode) subscribes every check to the full `alertChannels` array; refining it per-monitor is a follow-up.
- **End-to-end validation** against a real Uptrends account across every monitor type.

## Related

- [Datadog → Checkly migrator](https://github.com/checkly-solutions/datadog-export-checkly-migration) (reference architecture)
- [Pingdom → Checkly migrator](https://github.com/checkly-solutions/pingdom-migration)
- [New Relic → Checkly migrator](https://github.com/checkly-solutions/newrelic-migrator)
- [Checkly SSL Monitor docs](https://www.checklyhq.com/docs/constructs/ssl-monitor/)
- [Uptrends REST API docs](https://www.uptrends.com/support/kb/api/)

## License

MIT
