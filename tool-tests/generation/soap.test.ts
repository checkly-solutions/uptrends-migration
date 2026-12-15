/**
 * Structural assertions on step 04e's generated SOAP ApiCheck code.
 */

import { strict as assert } from 'node:assert';
import { describe, it } from 'node:test';

import {
  generateWebserviceApiCheckCode,
  mergeSoapHeaders,
} from '../../src/04e-generate-webservice-api-check-constructs-from-json.ts';
import { soapWithContentType, soapWithoutContentType } from '../fixtures/sample-monitors.ts';

describe('mergeSoapHeaders', () => {
  it('injects a text/xml Content-Type default when the source has none', () => {
    const merged = mergeSoapHeaders(null);
    assert.equal(merged.length, 1);
    assert.equal(merged[0].Name, 'Content-Type');
    assert.match(merged[0].Value, /^text\/xml/);
  });

  it('keeps an existing Content-Type intact, including SOAP 1.2 application/soap+xml', () => {
    const merged = mergeSoapHeaders([
      { Name: 'Content-Type', Value: 'application/soap+xml; charset=utf-8' },
      { Name: 'SOAPAction', Value: 'Op' },
    ]);
    assert.equal(merged.length, 2);
    assert.equal(merged[0].Value, 'application/soap+xml; charset=utf-8');
  });
});

describe('generateWebserviceApiCheckCode', () => {
  it('defaults to POST and emits bodyType: "RAW" for the XML envelope', () => {
    const code = generateWebserviceApiCheckCode(soapWithoutContentType());
    assert.match(code, /new ApiCheck\("soap-/);
    assert.match(code, /method: "POST"/);
    assert.match(code, /bodyType: "RAW"/);
    assert.match(code, /Content-Type.*text\/xml/);
    assert.match(code, /AssertionBuilder\.textBody\(\)\.contains\("<AddResult>"\)/);
  });

  it('preserves an explicit Content-Type header and SOAPAction, and emits basicAuth', () => {
    const code = generateWebserviceApiCheckCode(soapWithContentType());
    assert.match(code, /application\/soap\+xml/);
    assert.match(code, /SOAPAction/);
    assert.match(code, /basicAuth: \{ username: "soapuser", password: "\{\{SOAP_PWD\}\}" \}/);
    assert.match(code, /privateLocations: \["internal-dc1"\]/);
  });

  it('warns when the source monitor has no RequestBody', () => {
    const m = soapWithoutContentType();
    m.raw.RequestBody = null;
    const code = generateWebserviceApiCheckCode(m);
    assert.match(code, /WARNING:.*no RequestBody/);
  });
});
