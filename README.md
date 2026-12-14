# Uptrends → Checkly Migration Tool

Automated migration of Uptrends synthetic monitors (Certificate, DNS, HTTP, HTTPS, HttpCustom, Transaction, MultiStepApi, RealBrowserCheck) into deployment-ready Checkly CLI TypeScript constructs. Modeled on the Datadog → Checkly migrator.

> **Status:** `0.1` scaffold. Export + normalize + SSL (Certificate) generator are functional. HTTP / DNS / Transaction / Browser generators are stubbed with TODOs. See [Roadmap](#roadmap).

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

| Uptrends monitor type | Checkly target | Status |
|---|---|---|
| `Certificate` | `SslMonitor` | ✅ Fully automated. `CertificateExpirationWarningDays` → `sslConfig.alertDaysBeforeExpiry` + `daysUntilExpiry > N` assertion. `CertificateName`, `CertificateIssuerName`, `CertificateFingerprint` → matching `SslAssertionBuilder.certificate(...)` assertions |
| `Http` / `Https` | `ApiCheck` | ⏳ Stub. URL, method, headers, body, basic auth, `LoadTimeLimit1` → `maxResponseTime` |
| `HttpCustom` | `ApiCheck` | ⏳ Stub. Same as Http; template parameters flagged in the migration report |
| `Dns` | `DnsMonitor` | ⏳ Stub. `DnsQuery` → `query`, `DnsServer` → `nameServer`, `DnsExpectedResult` → `textAnswer().contains(...)`. Defaults to `recordType: 'A'` |
| `Transaction` / `MultiStepApi` | `MultiStepCheck` + Playwright spec | 🚧 Not yet migrated |
| `RealBrowserCheck` / `FullPageCheck` | `BrowserCheck` + Playwright spec | 🚧 Not yet migrated |
| Monitor status (`IsActive`) | `activated` | ✅ Done in step 02 normalization |
| Notification setting (`GenerateAlert`) | `muted` | ✅ Done in SSL generator; propagate to others |
| Public checkpoints | Public locations | ⚠️ Narrow mapping table; unknown cities fall back to `us-east-1` and are flagged in the report |
| Private checkpoints | Private locations | ⚠️ Slugified by checkpoint name; operator must pre-create matching Checkly private locations |

### Not Migrated (no Checkly equivalent)

- `Smtp`, `Pop3`, `Imap` — Checkly has no mail protocol monitors
- `MsSql`, `MySql` — Checkly has no database query monitors
- `Ping` (ICMP) — recreate as `IcmpMonitor` manually
- `Sftp` — Checkly has no SFTP monitor
- `WebserviceHttp` / `WebserviceHttps` — SOAP-focused; closest Checkly equivalent is an `ApiCheck` with a hand-written XML body assertion

Unsupported monitors land in `exports/skipped-monitors.json` with the reason recorded for the migration report.

## Pipeline

```
01 export           Uptrends API → exports/monitors.json + checkpoints.json + ...
02 convert:api      exports/monitors.json → exports/normalized-monitors.json
03 filter-transaction  splits normalized monitors into single-request / transaction / browser partitions
04  http            single-request-monitors.json → __checks__/api/{public,private}/*.check.ts  [stub]
04b ssl             normalized Certificate monitors → __checks__/ssl/{public,private}/*.check.ts  ✅
04c dns             normalized Dns monitors → __checks__/dns/{public,private}/*.check.ts  [stub]
```

Every step is idempotent — once an earlier step's JSON exists in `exports/`, a later step can be rerun on its own.

## Repo Layout

```
src/
├── 01-initial-uptrends-export.ts        # Uptrends API → JSON files
├── 02-convert-uptrends-api-to-json.ts   # Normalize + split locations
├── 03-filter-transaction-from-api-json.ts
├── 04-generate-api-check-constructs-from-json.ts   # stub
├── 04b-generate-ssl-monitor-constructs.ts          # fully implemented
├── 04c-generate-dns-monitor-constructs.ts          # stub
└── shared/
    ├── types.ts            # UptrendsMonitor + NormalizedMonitor shapes
    ├── output-config.ts    # account-name + output-root resolution
    ├── uptrends-client.ts  # fetch-based REST v4 client
    └── utils.ts            # convertFrequency, uniqueLogicalId, escapeString, ...
```

## Roadmap

1. **HTTP ApiCheck generator (04)** — URL + method + headers + body, `LoadTimeLimit1` → `maxResponseTime`, basic auth
2. **DNS generator (04c)** — mirrors the Datadog 04c pattern
3. **Transaction / MultiStepApi** — Uptrends' JSON step format → Playwright spec + MultiStepCheck
4. **Browser (RealBrowserCheck / FullPageCheck)** — screenshot script, performance budget
5. **Alert channel + operator mapping** — Uptrends operators → Checkly alert channels
6. **Migration report (step 12 equivalent)** — markdown summary + mapping CSV with `migration_check_id:<guid>` traceability tags
7. **Tool-test suite** — fixtures per monitor type, generation tests, parity assertions

## Related

- [Datadog → Checkly migrator](https://github.com/checkly-solutions/datadog-export-checkly-migration) (reference architecture)
- [Pingdom → Checkly migrator](https://github.com/checkly-solutions/pingdom-migration)
- [New Relic → Checkly migrator](https://github.com/checkly-solutions/newrelic-migrator)
- [Checkly SSL Monitor docs](https://www.checklyhq.com/docs/constructs/ssl-monitor/)
- [Uptrends REST API docs](https://www.uptrends.com/support/kb/api/)

## License

MIT
