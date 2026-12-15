/**
 * Structural assertions on steps 04g (Transaction scaffold) and 04h
 * (RealBrowserCheck / FullPageCheck) generated code.
 */

import { strict as assert } from 'node:assert';
import { describe, it } from 'node:test';

import {
  deriveStartUrl,
  generateBrowserCheckCode as transactionBrowserCheck,
  generateTransactionSpec,
} from '../../src/04g-generate-transaction-browser-check-constructs-from-json.ts';
import {
  generateBrowserCheckCode as realBrowserCheckCode,
  generateFullPageSpec,
  generateRealBrowserSpec,
} from '../../src/04h-generate-real-browser-check-constructs-from-json.ts';
import {
  fullPage,
  realBrowser,
  transactionJsonScript,
  transactionPlainText,
} from '../fixtures/sample-monitors.ts';

describe('Transaction scaffold (step 04g)', () => {
  it('derives start URL from Url when present', () => {
    assert.equal(deriveStartUrl(transactionPlainText()), 'https://shop.example.com/');
  });

  it('derives start URL from the JSON "url" key when Url is empty', () => {
    assert.equal(
      deriveStartUrl(transactionJsonScript()),
      'https://intranet.example.corp/dashboard',
    );
  });

  it('emits a MANUAL REVIEW banner and preserves the raw script as comments', () => {
    const spec = generateTransactionSpec(transactionPlainText());
    assert.match(spec, /!! MANUAL REVIEW REQUIRED !!/);
    assert.match(spec, /Step 1: navigate to https:\/\/shop\.example\.com\//);
  });

  it('starts the Playwright test with page.goto(startUrl)', () => {
    const spec = generateTransactionSpec(transactionPlainText());
    assert.match(spec, /await page\.goto\("https:\/\/shop\.example\.com\/"\)/);
  });

  it('BrowserCheck construct starts activated: false with a manual-review tag', () => {
    const code = transactionBrowserCheck(transactionPlainText(), 'checkout.spec.ts');
    assert.match(code, /new BrowserCheck\("tx-/);
    assert.match(code, /activated: false/);
    assert.match(code, /"manual-review"/);
  });
});

describe('RealBrowserCheck (step 04h)', () => {
  it('emits page.goto + status < 400 assertion', () => {
    const spec = generateRealBrowserSpec(realBrowser());
    assert.match(spec, /await page\.goto\("https:\/\/www\.example\.com\/pricing"\)/);
    assert.match(spec, /expect\(response!\.status\(\),.*\)\.toBeLessThan\(400\)/);
    // No TODO comments — RealBrowserCheck is a deterministic translation.
    assert.doesNotMatch(spec, /TODO:/);
  });

  it('BrowserCheck construct preserves IsActive (no scaffold gate)', () => {
    const code = realBrowserCheckCode(realBrowser(), 'rbc.spec.ts');
    assert.match(code, /new BrowserCheck\("rbc-/);
    assert.match(code, /activated: true/);
  });
});

describe('FullPageCheck (step 04h)', () => {
  it('uses waitUntil: "load" and waits for networkidle', () => {
    const spec = generateFullPageSpec(fullPage());
    assert.match(spec, /waitUntil: "load"/);
    assert.match(spec, /waitForLoadState\("networkidle"\)/);
  });

  it('includes a Web Vitals / Lighthouse TODO pointer', () => {
    const spec = generateFullPageSpec(fullPage());
    assert.match(spec, /TODO:.*Web Vitals.*LCP.*FCP.*CLS/s);
  });

  it('uses the fpc- logical id prefix', () => {
    const code = realBrowserCheckCode(fullPage(), 'fpc.spec.ts');
    assert.match(code, /new BrowserCheck\("fpc-/);
  });
});
