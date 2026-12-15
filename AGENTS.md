# AGENTS.md

Operating manual for AI coding assistants (Claude Code, Codex, and friends) working in this repo. Read this first, then defer to `README.md` for depth.

## What this is

A one-way ETL pipeline that converts Uptrends monitors into deployment-ready **Checkly CLI TypeScript constructs**. It reads from the Uptrends REST API and writes a self-contained Checkly project to `checkly-migrated/<account-name>/`. Every entry point is a numbered script under `src/` run in sequence.

The migrator is modeled directly on the Datadog migrator at `checkly-solutions/datadog-export-checkly-migration` — when extending a step, read the corresponding step there first and follow the same conventions (ESM `.ts` imports, shared helpers, standalone vs inline modes).

## Running scripts

TypeScript runs directly via `jiti` — there is no build step. Every script is invoked as `node --import jiti/register src/NN-name.ts`, wrapped in an npm script.

```bash
npm install
cp .env.example .env            # fill in UPTRENDS_* and CHECKLY_* credentials
npm run migrate:all             # export + normalize + current generators (ssl only right now)
```

Individual stages (see `package.json`):

```bash
npm run export                # 01  Uptrends API → exports/*.json
npm run convert:api           # 02  normalize monitors + skip unsupported types
npm run filter-transaction    # 03  partition single-request / transaction / browser
npm run generate:http         # 04  HTTP → UrlMonitor (bare GET) or ApiCheck ✅
npm run generate:ssl          # 04b Certificate → SslMonitor ✅
npm run generate:dns          # 04c Dns → DnsMonitor ✅
npm run generate:icmp         # 04d Ping → IcmpMonitor ✅
npm run generate:soap         # 04e WebserviceHttp(s) → ApiCheck (SOAP) ✅
npm run generate:multistep    # 04f MultiStepApi → MultiStepCheck ✅
npm run generate:transaction  # 04g Transaction → BrowserCheck (scaffold) ⚠️
npm run generate:realbrowser  # 04h RealBrowserCheck / FullPageCheck → BrowserCheck ✅
npm run generate:alerts       # 09  operators + integrations → default_resources/alertChannels.ts ✅
npm run generate:report       # 10  migration-report.md + .json + migration-mapping.csv ✅
npm run test:tool             # node:test suite covering routing, every generator, and the report helper
```

## Conventions that bite if missed

- **ESM + `.ts` import specifiers.** `package.json` has `"type": "module"` and `tsconfig` uses `NodeNext`. Relative imports must include the `.ts` extension (e.g. `import { ... } from './shared/utils.ts'`).
- **Public/private split is structural.** A monitor whose `privateLocations` array is non-empty is routed to `private/` folders; everything else goes to `public/`. Keep both paths in sync when editing a generator.
- **Safe-by-default activation.** Generated check groups will be `activated: false` once group scaffolding lands; individual checks preserve the Uptrends `IsActive` state. Don't flip these to active in the generator.
- **Shared helpers only.** Frequency conversion, logical-id derivation, filename sanitization, and string escaping all live in `src/shared/utils.ts`. Don't reimplement them in a numbered step.
- **Keep the raw monitor around.** `NormalizedMonitor.raw` carries the full Uptrends payload. Generators read it when they need a field the normalizer hasn't surfaced yet; pulling a new field into the generator is preferable to extending the normalizer prematurely.
- **Inline vs standalone modes.** SSL / DNS generators honor `CHECKLY_SSL_PROJECT_NAME` / `CHECKLY_DNS_PROJECT_NAME` to split that monitor type into its own standalone Checkly project. Mirror the 04b pattern when adding a new generator that could benefit from this.

## Checkly capability claims — verify, don't guess

When mapping an Uptrends feature to a Checkly construct, verify against live Checkly docs (checklyhq.com) rather than this repo's comments or the README mapping table. The Checkly CLI version in use is pinned in `package.json` (`^8.15.0`, the minimum that ships `SslMonitor`).

## Reference architecture

- Numbered pipeline, strictly ordered. Scripts communicate via JSON files in `<outputRoot>/exports/`.
- Shared modules in `src/shared/` (types, output-config, API client, utils). Never hardcode paths in a numbered step; call `getOutputRoot()` / `getExportsDir()` from `output-config.ts`.
- Status in the monitor payload (`IsActive`, `GenerateAlert`) is the source of truth for `activated` / `muted` on the Checkly side.
- Every generated check will eventually carry a `migration_check_id:<MonitorGuid>` tag and a `source:uptrends` tag for traceability. The SSL generator already does this; keep the convention when writing new generators.
