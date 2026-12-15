/**
 * Structural assertions on step 04's generated UrlMonitor / ApiCheck code.
 *
 * These tests don't execute the generated Playwright or Checkly code; they
 * check that the emitted .check.ts file:
 *   - uses the right construct (UrlMonitor vs ApiCheck)
 *   - carries the migration_check_id tag for traceability
 *   - preserves request details (url, method, headers, body, auth, assertions)
 *   - emits the right private/public routing structure
 */

import { strict as assert } from 'node:assert';
import { describe, it } from 'node:test';

import {
  generateApiCheckCode,
  generateUrlMonitorCode,
} from '../../src/04-generate-api-check-constructs-from-json.ts';
import {
  httpBareGet,
  httpPrivate,
  httpWithBasicAuth,
  httpWithBody,
  httpWithHeaders,
  httpWithMatchPatterns,
} from '../fixtures/sample-monitors.ts';

describe('generateUrlMonitorCode', () => {
  it('emits a UrlMonitor import and construct', () => {
    const code = generateUrlMonitorCode(httpBareGet());
    assert.match(code, /from "checkly\/constructs"/);
    assert.match(code, /new UrlMonitor\("url-/);
    assert.match(code, /UrlAssertionBuilder\.statusCode\(\)\.equals\(200\)/);
  });

  it('carries the migration tag on the construct', () => {
    const code = generateUrlMonitorCode(httpBareGet());
    assert.match(code, /migration_check_id:00000000-0000-0000-0000-fixturehttp01/);
    assert.match(code, /source:uptrends/);
  });

  it('emits privateLocations when the monitor is on a private checkpoint', () => {
    const code = generateUrlMonitorCode(httpPrivate());
    assert.match(code, /privateLocations: \["internal-dc1"\]/);
    assert.match(code, /locations: \[\]/);
    assert.match(code, /ipFamily: "IPv4"/);
  });
});

describe('generateApiCheckCode', () => {
  it('emits headers from RequestHeaders', () => {
    const code = generateApiCheckCode(httpWithHeaders());
    assert.match(code, /new ApiCheck\("api-/);
    assert.match(code, /headers: \[/);
    assert.match(code, /key: "Authorization", value: "Bearer \{\{TOKEN\}\}"/);
  });

  it('emits body + inferred JSON bodyType for POSTs with application/json', () => {
    const code = generateApiCheckCode(httpWithBody());
    assert.match(code, /method: "POST"/);
    assert.match(code, /body: `\{"probe":1\}`/);
    assert.match(code, /bodyType: "JSON"/);
  });

  it('emits basicAuth from UserName/Password + AuthenticationType "Basic"', () => {
    const code = generateApiCheckCode(httpWithBasicAuth());
    assert.match(code, /basicAuth: \{ username: "staging", password: "\{\{STAGING_PWD\}\}" \}/);
  });

  it('emits one textBody().contains assertion per HttpCustom MatchPatterns entry', () => {
    const code = generateApiCheckCode(httpWithMatchPatterns());
    assert.match(code, /AssertionBuilder\.textBody\(\)\.contains\("All systems operational"\)/);
    assert.match(code, /AssertionBuilder\.textBody\(\)\.contains\("status: ok"\)/);
  });

  it('keeps the migration tag on ApiCheck output too', () => {
    const code = generateApiCheckCode(httpWithHeaders());
    assert.match(code, /migration_check_id:00000000-0000-0000-0000-fixturehttp02/);
    assert.match(code, /uptrends:httpcustom/);
  });
});
