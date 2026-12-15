/**
 * Tests for step 09's alert-plan builder and alertChannels.ts renderer.
 */

import { strict as assert } from 'node:assert';
import { describe, it } from 'node:test';

import {
  buildAlertPlan,
  extractOperatorGroupGuids,
  renderAlertChannelsTs,
} from '../../src/09-generate-alert-channels.ts';
import type {
  UptrendsIntegration,
  UptrendsMonitor,
  UptrendsOperator,
  UptrendsOperatorGroup,
} from '../../src/shared/types.ts';

function monitor(guid: string, name: string, operatorGroupGuids: string[]): UptrendsMonitor {
  return {
    MonitorGuid: guid,
    Name: name,
    MonitorType: 'Https',
    IsActive: true,
    GenerateAlert: true,
    CheckInterval: 5,
    OperatorGroupGuids: operatorGroupGuids,
  } as unknown as UptrendsMonitor;
}

const operators: UptrendsOperator[] = [
  { OperatorGuid: 'op-1', Name: 'Pat Example', Email: 'pat@example.com' },
  { OperatorGuid: 'op-2', Name: 'Sam Example', Email: 'sam@example.com', MobilePhone: '5555551234', SmsCountryCode: '1' },
  { OperatorGuid: 'op-dup', Name: 'Dup Email', Email: 'PAT@example.com' },
  { OperatorGuid: 'op-empty', Name: 'No Targets' },
];

const operatorGroups: UptrendsOperatorGroup[] = [
  { OperatorGroupGuid: 'grp-ops', Name: 'Ops', OperatorGuids: ['op-1', 'op-2'], IntegrationGuids: ['int-slack'] },
  { OperatorGroupGuid: 'grp-dup', Name: 'Ops duplicates', OperatorGuids: ['op-dup', 'op-empty'] },
];

const integrations: UptrendsIntegration[] = [
  { IntegrationGuid: 'int-slack', Name: 'Prod Slack', IntegrationType: 'Slack', Url: 'https://hooks.slack.com/services/x/y/z' },
  { IntegrationGuid: 'int-pd', Name: 'Prod PagerDuty', IntegrationType: 'PagerDuty', Url: 'https://events.pagerduty.com/x' },
  { IntegrationGuid: 'int-nolabel', Name: 'Mystery hook', IntegrationType: 'Unknown', Url: null },
];

describe('extractOperatorGroupGuids', () => {
  it('reads top-level OperatorGroupGuids', () => {
    const guids = extractOperatorGroupGuids(monitor('m1', 'x', ['grp-a', 'grp-b']));
    assert.deepEqual(guids, ['grp-a', 'grp-b']);
  });

  it('reads nested OperatorGroups[].OperatorGroupGuid', () => {
    const m: UptrendsMonitor = {
      MonitorGuid: 'm2',
      Name: 'x',
      MonitorType: 'Https',
      IsActive: true,
      GenerateAlert: true,
      CheckInterval: 5,
      OperatorGroups: [{ OperatorGroupGuid: 'grp-c' }, { OperatorGroupGuid: 'grp-d' }],
    } as unknown as UptrendsMonitor;
    assert.deepEqual(extractOperatorGroupGuids(m), ['grp-c', 'grp-d']);
  });

  it('deduplicates across shapes', () => {
    const m: UptrendsMonitor = {
      MonitorGuid: 'm3',
      Name: 'x',
      MonitorType: 'Https',
      IsActive: true,
      GenerateAlert: true,
      CheckInterval: 5,
      OperatorGroupGuids: ['grp-a'],
      OperatorGroups: [{ OperatorGroupGuid: 'grp-a' }],
    } as unknown as UptrendsMonitor;
    assert.deepEqual(extractOperatorGroupGuids(m), ['grp-a']);
  });
});

describe('buildAlertPlan', () => {
  it('emits one channel per unique target and dedupes case-insensitively on email', () => {
    const plan = buildAlertPlan({
      operators,
      operatorGroups,
      integrations,
      monitors: [monitor('m-1', 'Prod uptime', ['grp-ops', 'grp-dup'])],
    });
    const emails = plan.channels.filter((c) => c.kind === 'email');
    assert.equal(emails.length, 2, 'op-1 and op-dup resolve to the same channel via email dedupe');
    assert.ok(emails.some((c) => c.address === 'pat@example.com'));
    assert.ok(emails.some((c) => c.address === 'sam@example.com'));
  });

  it('emits an SmsAlertChannel for operators with a MobilePhone + country code', () => {
    const plan = buildAlertPlan({
      operators,
      operatorGroups,
      integrations,
      monitors: [monitor('m-1', 'Prod uptime', ['grp-ops'])],
    });
    const sms = plan.channels.find((c) => c.kind === 'sms');
    assert.ok(sms);
    assert.equal(sms!.phoneNumber, '+15555551234');
  });

  it('classifies integrations by IntegrationType and flags missing Url as placeholder', () => {
    const plan = buildAlertPlan({
      operators,
      operatorGroups: [
        { OperatorGroupGuid: 'g', Name: 'g', IntegrationGuids: ['int-slack', 'int-pd', 'int-nolabel'] },
      ],
      integrations,
      monitors: [monitor('m-1', 'x', ['g'])],
    });
    const slack = plan.channels.find((c) => c.kind === 'slack');
    const pd = plan.channels.find((c) => c.kind === 'pagerduty');
    const unknown = plan.channels.find((c) => c.sourceGuid === 'int-nolabel');
    assert.ok(slack);
    assert.ok(pd);
    assert.ok(unknown);
    assert.equal(unknown!.kind, 'webhook');
    assert.equal(unknown!.placeholder, true);
    assert.match(unknown!.warnings[0] ?? '', /placeholder WebhookAlertChannel/);
  });

  it('attaches subscriptions to monitors and warns for unresolved groups', () => {
    const plan = buildAlertPlan({
      operators,
      operatorGroups,
      integrations,
      monitors: [
        monitor('m-a', 'A', ['grp-ops']),
        monitor('m-b', 'B', ['grp-ops', 'grp-missing']),
      ],
    });
    assert.equal(plan.monitorSubscriptions.length, 2);
    assert.ok(plan.monitorSubscriptions[0].channelVars.length > 0);
    assert.equal(plan.unresolvedGroups.length, 1);
    assert.equal(plan.unresolvedGroups[0].guid, 'grp-missing');
  });

  it('records a warning when an operator has no email or phone', () => {
    const plan = buildAlertPlan({
      operators,
      operatorGroups,
      integrations,
      monitors: [monitor('m-1', 'x', ['grp-dup'])],
    });
    assert.ok(plan.warnings.some((w) => /No Targets/.test(w)));
  });
});

describe('renderAlertChannelsTs', () => {
  it('emits imports for the kinds used', () => {
    const plan = buildAlertPlan({
      operators,
      operatorGroups,
      integrations,
      monitors: [monitor('m-1', 'x', ['grp-ops'])],
    });
    const ts = renderAlertChannelsTs(plan);
    assert.match(ts, /EmailAlertChannel/);
    assert.match(ts, /SmsAlertChannel/);
    assert.match(ts, /SlackAlertChannel/);
    assert.match(ts, /export const alertChannels = \[/);
  });

  it('includes a TODO on placeholder webhooks', () => {
    const plan = buildAlertPlan({
      operators,
      operatorGroups: [
        { OperatorGroupGuid: 'g', Name: 'g', IntegrationGuids: ['int-nolabel'] },
      ],
      integrations,
      monitors: [monitor('m-1', 'x', ['g'])],
    });
    const ts = renderAlertChannelsTs(plan);
    assert.match(ts, /TODO: fill in the real webhook URL/);
  });
});
