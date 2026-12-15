/**
 * Structural assertions on step 04f's generated MultiStepCheck + spec code.
 */

import { strict as assert } from 'node:assert';
import { describe, it } from 'node:test';

import {
  generateMultiStepCheckCode,
  generateMultiStepSpec,
  renderStep,
} from '../../src/04f-generate-multistep-check-constructs-from-json.ts';
import { multiStepApi } from '../fixtures/sample-monitors.ts';

describe('renderStep', () => {
  it('emits a request.post call with headers and JSON body when the body parses', () => {
    const step = {
      StepName: 'Login',
      StepUrl: 'https://api.example.com/login',
      StepRequestMethod: 'POST',
      StepRequestHeaders: [{ Name: 'Content-Type', Value: 'application/json' }],
      StepRequestBody: '{"user":"test"}',
      StepExpectedHttpStatusCode: 200,
    };
    const code = renderStep(step, 0);
    assert.match(code, /const step1 = await request\.post\("https:\/\/api\.example\.com\/login"/);
    assert.match(code, /data: \{"user":"test"\}/);
    assert.match(code, /expect\(step1\.status\(\)\)\.toBe\(200\)/);
  });

  it('keeps the raw body as a template literal when it is not JSON', () => {
    const step = {
      StepUrl: 'https://api.example.com/echo',
      StepRequestMethod: 'POST',
      StepRequestBody: 'plain text body',
      StepExpectedHttpStatusCode: 204,
    };
    const code = renderStep(step, 0);
    assert.match(code, /data: `plain text body`/);
  });

  it('falls back to ok() when no expected status code is set', () => {
    const step = { StepUrl: 'https://api.example.com/x' };
    const code = renderStep(step, 1);
    assert.match(code, /expect\(step2\.ok\(\)\)\.toBeTruthy\(\)/);
  });

  it('emits a WARNING comment for an unrecognized HTTP method', () => {
    const step = { StepUrl: 'https://api.example.com/x', StepRequestMethod: 'MKCOL' };
    const code = renderStep(step, 0);
    assert.match(code, /WARNING: unrecognized method "MKCOL"/);
    assert.match(code, /request\.fetch/);
  });
});

describe('generateMultiStepSpec', () => {
  it('renders one step per MsaSteps entry with a TODO marker', () => {
    const spec = generateMultiStepSpec(multiStepApi());
    assert.match(spec, /from "@checkly\/playwright-test"/);
    assert.match(spec, /Step 1 — Login/);
    assert.match(spec, /Step 2 — Get profile/);
    const todos = spec.match(/TODO: capture JSONPath variables/g) ?? [];
    assert.equal(todos.length, 2);
  });
});

describe('generateMultiStepCheckCode', () => {
  it('wires the spec filename via code.entrypoint', () => {
    const code = generateMultiStepCheckCode(multiStepApi(), 'login-then-profile.spec.ts');
    assert.match(code, /new MultiStepCheck\("msc-/);
    assert.match(code, /entrypoint: path\.join\(__dirname, "login-then-profile\.spec\.ts"\)/);
  });
});
