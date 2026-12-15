/**
 * Tests for step 10's checklyTypeFor() helper. The routing in the migration
 * report has to stay in lock-step with step 04's actual generator behavior,
 * so a check mapped to UrlMonitor here must also become a UrlMonitor in the
 * __checks__/url/ tree, and so on.
 */

import { strict as assert } from 'node:assert';
import { describe, it } from 'node:test';

import { checklyTypeFor } from '../../src/10-generate-migration-report.ts';
import {
  certificate,
  dnsA,
  fullPage,
  httpBareGet,
  httpWithHeaders,
  multiStepApi,
  pingIpv4,
  realBrowser,
  soapWithContentType,
  transactionPlainText,
} from '../fixtures/sample-monitors.ts';

describe('checklyTypeFor', () => {
  it('maps Certificate to SslMonitor', () => {
    assert.equal(checklyTypeFor(certificate()), 'SslMonitor');
  });

  it('maps bare GET Http/Https to UrlMonitor', () => {
    assert.equal(checklyTypeFor(httpBareGet()), 'UrlMonitor');
  });

  it('maps HttpCustom with headers to ApiCheck', () => {
    assert.equal(checklyTypeFor(httpWithHeaders()), 'ApiCheck');
  });

  it('maps WebserviceHttp(s) to ApiCheck', () => {
    assert.equal(checklyTypeFor(soapWithContentType()), 'ApiCheck');
  });

  it('maps Dns to DnsMonitor', () => {
    assert.equal(checklyTypeFor(dnsA()), 'DnsMonitor');
  });

  it('maps Ping to IcmpMonitor', () => {
    assert.equal(checklyTypeFor(pingIpv4()), 'IcmpMonitor');
  });

  it('maps MultiStepApi to MultiStepCheck', () => {
    assert.equal(checklyTypeFor(multiStepApi()), 'MultiStepCheck');
  });

  it('maps Transaction / RealBrowserCheck / FullPageCheck to BrowserCheck', () => {
    assert.equal(checklyTypeFor(transactionPlainText()), 'BrowserCheck');
    assert.equal(checklyTypeFor(realBrowser()), 'BrowserCheck');
    assert.equal(checklyTypeFor(fullPage()), 'BrowserCheck');
  });

  it('maps unsupported source types to Unsupported', () => {
    const m = httpBareGet();
    (m as unknown as { type: string }).type = 'Smtp';
    assert.equal(checklyTypeFor(m), 'Unsupported');
  });
});
