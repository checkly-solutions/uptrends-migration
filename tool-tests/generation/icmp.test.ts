/**
 * Structural assertions on step 04d's generated IcmpMonitor code.
 */

import { strict as assert } from 'node:assert';
import { describe, it } from 'node:test';

import {
  deriveHostname,
  generateIcmpMonitorCode,
} from '../../src/04d-generate-icmp-monitor-constructs.ts';
import { pingIpv4, pingIpv6, pingUrlFallback } from '../fixtures/sample-monitors.ts';

describe('deriveHostname', () => {
  it('returns NetworkAddress verbatim when it is a bare hostname', () => {
    assert.equal(deriveHostname(pingIpv4().raw), 'edge.example.com');
  });

  it('falls back to Url and strips the scheme + path', () => {
    assert.equal(deriveHostname(pingUrlFallback().raw), 'host.example.com');
  });

  it('returns an empty string when neither field is set', () => {
    assert.equal(deriveHostname({ MonitorGuid: 'x', Name: 'x', MonitorType: 'Ping', IsActive: true, GenerateAlert: true, CheckInterval: 5 }), '');
  });
});

describe('generateIcmpMonitorCode', () => {
  it('emits IcmpMonitor with hostname', () => {
    const code = generateIcmpMonitorCode(pingIpv4());
    assert.match(code, /new IcmpMonitor\("icmp-/);
    assert.match(code, /hostname: "edge\.example\.com"/);
    assert.doesNotMatch(code, /ipFamily:/);
  });

  it('emits ipFamily "IPv6" when IpVersion is IpV6', () => {
    const code = generateIcmpMonitorCode(pingIpv6());
    assert.match(code, /hostname: "ipv6\.example\.com"/);
    assert.match(code, /ipFamily: "IPv6"/);
  });

  it('throws when neither NetworkAddress nor Url is set', () => {
    const m = pingIpv4();
    m.raw.NetworkAddress = null;
    m.raw.Url = null;
    assert.throws(() => generateIcmpMonitorCode(m), /no NetworkAddress or Url/);
  });
});
