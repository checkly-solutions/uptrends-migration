/**
 * Tests the shouldBeUrlMonitor predicate that routes between UrlMonitor and
 * ApiCheck in step 04. Routing changes here must stay in lock-step with the
 * generator (src/04-generate-api-check-constructs-from-json.ts) and the
 * migration report's checklyTypeFor() helper.
 */

import { strict as assert } from 'node:assert';
import { describe, it } from 'node:test';

import { shouldBeUrlMonitor } from '../../src/shared/http-routing.ts';
import {
  httpBareGet,
  httpWithBasicAuth,
  httpWithBody,
  httpWithHeaders,
  httpWithMatchPatterns,
  dnsA,
  pingIpv4,
} from '../fixtures/sample-monitors.ts';

describe('shouldBeUrlMonitor', () => {
  it('returns true for bare GET with no headers/body/auth/match patterns', () => {
    assert.equal(shouldBeUrlMonitor(httpBareGet()), true);
  });

  it('returns false when custom headers are present', () => {
    assert.equal(shouldBeUrlMonitor(httpWithHeaders()), false);
  });

  it('returns false when a request body is present', () => {
    assert.equal(shouldBeUrlMonitor(httpWithBody()), false);
  });

  it('returns false when basic auth is present', () => {
    assert.equal(shouldBeUrlMonitor(httpWithBasicAuth()), false);
  });

  it('returns false when HttpCustom MatchPatterns are present', () => {
    assert.equal(shouldBeUrlMonitor(httpWithMatchPatterns()), false);
  });

  it('returns false for non-HTTP monitor types', () => {
    assert.equal(shouldBeUrlMonitor(dnsA()), false);
    assert.equal(shouldBeUrlMonitor(pingIpv4()), false);
  });

  it('returns false when HttpMethod is explicitly POST', () => {
    const m = httpBareGet();
    m.raw.HttpMethod = 'POST';
    assert.equal(shouldBeUrlMonitor(m), false);
  });

  it('treats an unset AuthenticationType of "None" as no auth', () => {
    const m = httpBareGet();
    m.raw.AuthenticationType = 'None';
    assert.equal(shouldBeUrlMonitor(m), true);
  });

  it('respects a non-None AuthenticationType even without a UserName', () => {
    const m = httpBareGet();
    m.raw.AuthenticationType = 'Ntlm';
    assert.equal(shouldBeUrlMonitor(m), false);
  });
});
