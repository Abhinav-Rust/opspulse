/**
 * Alarm processor tests — EventBridge CloudWatch Alarm State Change handling.
 * Zero AWS credentials, zero AWS SDK.
 * Run: node --test services/api/tests/alarm.test.mjs
 */
import test from 'node:test';
import assert from 'node:assert/strict';

import { createAlarmProcessor, parseAlarmEvent } from '../src/alarm_processor.ts';
import { FIXED_NOW, makeDeps } from './fakes.mjs';

function alarmEvent(state, overrides = {}) {
  return {
    source: 'aws.cloudwatch',
    'detail-type': 'CloudWatch Alarm State Change',
    region: 'ap-south-1',
    detail: {
      alarmName: 'p99-latency-high',
      state: { value: state, reason: 'Threshold Crossed: 1 datapoint [97.5] was greater than the threshold (90.0).' },
      trigger: { metricName: 'p99', namespace: 'AWS/Lambda' },
      ...overrides,
    },
  };
}

test('parseAlarmEvent extracts alarm name, state, reason and metric', () => {
  const parsed = parseAlarmEvent(alarmEvent('ALARM'));
  assert.equal(parsed.alarmName, 'p99-latency-high');
  assert.equal(parsed.state, 'ALARM');
  assert.equal(parsed.metricName, 'p99');
  assert.ok(parsed.reason.includes('Threshold Crossed'));
});

test('parseAlarmEvent tolerates a malformed event', () => {
  const parsed = parseAlarmEvent({});
  assert.equal(parsed.alarmName, 'unknown-alarm');
  assert.equal(parsed.state, 'UNKNOWN');
});

test('ALARM state creates an incident and an audit log entry', async () => {
  const { deps, incidents, auditLogs } = makeDeps();
  const handle = createAlarmProcessor({ deps, workspaceId: 'ws-test' });
  const res = await handle(alarmEvent('ALARM'));
  assert.equal(res.statusCode, 200);
  assert.equal(incidents.size, 1);
  const [incident] = [...incidents.values()];
  assert.equal(incident.title, 'CloudWatch alarm: p99-latency-high');
  assert.equal(incident.severity, 'critical');
  assert.equal(incident.service, 'p99');
  assert.equal(auditLogs.length, 1);
  assert.equal(auditLogs[0].requestedBy, 'eventbridge');
  assert.equal(auditLogs[0].recordedAt, FIXED_NOW.toISOString());
});

test('OK and INSUFFICIENT_DATA states are no-ops', async () => {
  for (const state of ['OK', 'INSUFFICIENT_DATA']) {
    const { deps, incidents, auditLogs } = makeDeps();
    const handle = createAlarmProcessor({ deps, workspaceId: 'ws-test' });
    const res = await handle(alarmEvent(state));
    assert.equal(res.statusCode, 200);
    assert.equal(incidents.size, 0);
    assert.equal(auditLogs.length, 0);
  }
});

test('processor never leaks credentials in output', async () => {
  const { deps } = makeDeps();
  const handle = createAlarmProcessor({ deps, workspaceId: 'ws-test' });
  const res = await handle(alarmEvent('ALARM'));
  assert.equal(JSON.stringify(res).toLowerCase().includes('aws_secret_access_key'), false);
});
