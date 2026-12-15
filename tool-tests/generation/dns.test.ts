/**
 * Structural assertions on step 04c's generated DnsMonitor code.
 */

import { strict as assert } from 'node:assert';
import { describe, it } from 'node:test';

import {
  deriveRecordType,
  generateDnsMonitorCode,
} from '../../src/04c-generate-dns-monitor-constructs.ts';
import { dnsA, dnsUnknownRecordType } from '../fixtures/sample-monitors.ts';

describe('deriveRecordType', () => {
  it('normalizes known Uptrends DnsLookupType values to Checkly recordType', () => {
    for (const rt of ['A', 'AAAA', 'CNAME', 'MX', 'TXT']) {
      const m = dnsA();
      m.raw.DnsLookupType = rt.toLowerCase();
      assert.equal(deriveRecordType(m.raw).recordType, rt);
    }
  });

  it('defaults to A and emits a warning for unrecognized types', () => {
    const result = deriveRecordType(dnsUnknownRecordType().raw);
    assert.equal(result.recordType, 'A');
    assert.match(result.warning ?? '', /WHATEVER.*not a Checkly DnsMonitor recordType/);
  });

  it('defaults to A when DnsLookupType is missing entirely', () => {
    const m = dnsA();
    m.raw.DnsLookupType = null;
    const result = deriveRecordType(m.raw);
    assert.equal(result.recordType, 'A');
    assert.equal(result.warning, undefined);
  });
});

describe('generateDnsMonitorCode', () => {
  it('emits DnsMonitor with request + textAnswer assertion', () => {
    const code = generateDnsMonitorCode(dnsA());
    assert.match(code, /new DnsMonitor\("dns-/);
    assert.match(code, /recordType: "A"/);
    assert.match(code, /query: "api\.example\.com"/);
    assert.match(code, /nameServer: "8\.8\.8\.8"/);
    assert.match(code, /DnsAssertionBuilder\.textAnswer\(\)\.contains\("203\.0\.113\.42"\)/);
  });

  it('propagates the recordType warning into the header comment', () => {
    const code = generateDnsMonitorCode(dnsUnknownRecordType());
    assert.match(code, /WARNING:.*DnsLookupType "WHATEVER"/);
  });

  it('carries migration_check_id tag and uptrends:dns marker', () => {
    const code = generateDnsMonitorCode(dnsA());
    assert.match(code, /migration_check_id:00000000-0000-0000-0000-fixturedns01/);
    assert.match(code, /uptrends:dns/);
  });
});
