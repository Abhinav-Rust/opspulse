/**
 * Handler tests — routing, validation, Bedrock diagnostics, SSM remediation,
 * FinOps scanning. Zero AWS credentials, zero AWS SDK.
 * Run: node --test services/api/tests/api.test.mjs
 */
import test from 'node:test';
import assert from 'node:assert/strict';

import { POLICY_VERSION, VIOLATION } from '../src/safety_policy.ts';
import { createHandler, detectAnomaly } from '../src/handlers.ts';
import { FIXED_NOW, baseRequest, event, makeDeps, makeIncident } from './fakes.mjs';

const WS = { 'x-opspulse-workspace-id': 'ws-test' };

test('GET /health returns ok with safety policy metadata', async () => {
  const { deps } = makeDeps();
  const res = await createHandler({ deps })(event('GET', '/health'));
  assert.equal(res.statusCode, 200);
  const body = JSON.parse(res.body);
  assert.equal(body.status, 'ok');
  assert.equal(body.safetyPolicy.policyVersion, POLICY_VERSION);
});

test('GET /api/incidents returns stored incidents for the workspace', async () => {
  const { deps, incidents } = makeDeps();
  incidents.set('ws-test::INC-9', makeIncident({ id: 'INC-9' }));
  const res = await createHandler({ deps })(event('GET', '/api/incidents', { headers: WS }));
  assert.equal(res.statusCode, 200);
  assert.equal(JSON.parse(res.body).incidents.length, 1);
});

test('GET /api/metrics and /api/nodes return arrays', async () => {
  const { deps } = makeDeps();
  const handle = createHandler({ deps });
  assert.deepEqual(JSON.parse((await handle(event('GET', '/api/metrics'))).body).metrics, []);
  assert.deepEqual(JSON.parse((await handle(event('GET', '/api/nodes'))).body).nodes, []);
});

test('POST /v1/traces rejects a missing workspace key with 401', async () => {
  const { deps } = makeDeps();
  const res = await createHandler({ deps })(event('POST', '/v1/traces', { body: { metrics: [] } }));
  assert.equal(res.statusCode, 401);
});

test('POST /v1/traces rejects a wrong workspace key with 403', async () => {
  const { deps } = makeDeps();
  const res = await createHandler({ deps, env: { workspaceKey: 'expected-key' } })(
    event('POST', '/v1/traces', {
      headers: { 'x-opspulse-workspace-key': 'wrong-key' },
      body: { metrics: [] },
    }),
  );
  assert.equal(res.statusCode, 403);
});

test('POST /v1/traces stores telemetry and creates an incident on anomaly', async () => {
  const { deps, telemetry, incidents } = makeDeps();
  const res = await createHandler({ deps })(
    event('POST', '/v1/traces', {
      headers: { 'x-opspulse-workspace-key': 'k' },
      body: { workspaceId: 'ws-test', service: 'api', metrics: [{ name: 'cpu', value: 97.5 }] },
    }),
  );
  assert.equal(res.statusCode, 202);
  const body = JSON.parse(res.body);
  assert.equal(body.anomaly, true);
  assert.ok(body.incidentId);
  assert.equal(telemetry.length, 1);
  assert.equal(incidents.size, 1);
});

test('POST /v1/traces with healthy metrics creates no incident', async () => {
  const { deps, incidents } = makeDeps();
  const res = await createHandler({ deps })(
    event('POST', '/v1/traces', {
      headers: { 'x-opspulse-workspace-key': 'k' },
      body: { workspaceId: 'ws-test', metrics: [{ name: 'cpu', value: 12 }] },
    }),
  );
  assert.equal(res.statusCode, 202);
  assert.equal(JSON.parse(res.body).anomaly, false);
  assert.equal(incidents.size, 0);
});

test('detectAnomaly flags values above the 90 threshold only', () => {
  assert.equal(detectAnomaly({ metrics: [{ name: 'a', value: 90 }] }).anomalous, false);
  assert.equal(detectAnomaly({ metrics: [{ name: 'a', value: 90.1 }] }).anomalous, true);
  assert.equal(detectAnomaly({}).anomalous, false);
});

test('POST /api/incidents/:id/diagnose returns a Bedrock diagnosis', async () => {
  const { deps, incidents } = makeDeps();
  incidents.set('ws-test::INC-1', makeIncident());
  const res = await createHandler({ deps })(
    event('POST', '/api/incidents/INC-1/diagnose', { headers: WS }),
  );
  assert.equal(res.statusCode, 200);
  const { diagnosis } = JSON.parse(res.body);
  assert.equal(diagnosis.source, 'bedrock-converse');
  assert.equal(diagnosis.confidence, 0.91);
  assert.equal(diagnosis.suggestedSsmDocument, 'OpsPulse-RestartService');
});

test('POST /api/incidents/:id/diagnose falls back when Bedrock throws', async () => {
  const { deps, incidents } = makeDeps();
  deps.bedrock = {
    async converse() {
      throw new Error('AccessDeniedException');
    },
  };
  incidents.set(
    'ws-test::INC-2',
    makeIncident({ id: 'INC-2', aiRootCause: 'Uncompressed logs', suggestedAction: 'Rotate logs' }),
  );
  const res = await createHandler({ deps })(
    event('POST', '/api/incidents/INC-2/diagnose', { headers: WS }),
  );
  assert.equal(res.statusCode, 200);
  const { diagnosis } = JSON.parse(res.body);
  assert.equal(diagnosis.source, 'deterministic-fallback');
  assert.equal(diagnosis.rootCause, 'Uncompressed logs');
});

test('POST /api/incidents/:id/diagnose returns 404 for unknown incident', async () => {
  const { deps } = makeDeps();
  const res = await createHandler({ deps })(
    event('POST', '/api/incidents/NOPE/diagnose', { headers: WS }),
  );
  assert.equal(res.statusCode, 404);
});

test('POST remediate executes SSM and writes an audit log when allowed', async () => {
  const { deps, ssmCalls, auditLogs, executions } = makeDeps();
  const res = await createHandler({ deps })(
    event('POST', '/api/incidents/INC-1/remediate', { body: baseRequest() }),
  );
  assert.equal(res.statusCode, 200);
  const { remediation } = JSON.parse(res.body);
  assert.equal(remediation.status, 'executed');
  assert.equal(remediation.commandId, 'cmd-12345');
  assert.equal(ssmCalls.length, 1);
  assert.equal(auditLogs.length, 1);
  assert.equal(auditLogs[0].allowed, true);
  assert.equal(executions.size, 1);
});

test('POST remediate returns 403 and never calls SSM when blocked', async () => {
  const { deps, ssmCalls, auditLogs } = makeDeps();
  const res = await createHandler({ deps })(
    event('POST', '/api/incidents/INC-1/remediate', {
      body: baseRequest({ targetTags: { env: 'prod-locked' } }),
    }),
  );
  assert.equal(res.statusCode, 403);
  const { remediation } = JSON.parse(res.body);
  assert.equal(remediation.status, 'blocked');
  assert.equal(ssmCalls.length, 0);
  assert.equal(auditLogs.length, 1);
  assert.equal(auditLogs[0].allowed, false);
  assert.ok(auditLogs[0].violations.includes(VIOLATION.PROTECTED_TAG));
});

test('POST remediate dryRun validates without dispatching SSM', async () => {
  const { deps, ssmCalls } = makeDeps();
  const res = await createHandler({ deps })(
    event('POST', '/api/incidents/INC-1/remediate', { body: baseRequest({ dryRun: true }) }),
  );
  assert.equal(res.statusCode, 200);
  assert.equal(JSON.parse(res.body).remediation.status, 'dry-run');
  assert.equal(ssmCalls.length, 0);
});

test('POST remediate enforces cooldown from the audit ledger', async () => {
  const { deps, executions, ssmCalls } = makeDeps();
  executions.set('ws-test::OpsPulse-RestartService', '2025-12-31T23:59:00.000Z');
  const res = await createHandler({ deps })(
    event('POST', '/api/incidents/INC-1/remediate', { body: baseRequest() }),
  );
  assert.equal(res.statusCode, 403);
  assert.ok(
    JSON.parse(res.body).remediation.verdict.violations.includes(VIOLATION.COOLDOWN_ACTIVE),
  );
  assert.equal(ssmCalls.length, 0);
});

test('POST remediate returns 400 on malformed JSON body', async () => {
  const { deps } = makeDeps();
  const res = await createHandler({ deps })({
    rawPath: '/api/incidents/INC-1/remediate',
    requestContext: { http: { method: 'POST', path: '/api/incidents/INC-1/remediate' } },
    headers: {},
    body: '{not-json',
  });
  assert.equal(res.statusCode, 400);
});

test('POST /api/finops/scan aggregates read-only findings', async () => {
  const { deps } = makeDeps();
  const res = await createHandler({ deps })(
    event('POST', '/api/finops/scan', { headers: WS, query: { region: 'ap-south-1' } }),
  );
  assert.equal(res.statusCode, 200);
  const { scan } = JSON.parse(res.body);
  assert.equal(scan.readOnly, true);
  assert.equal(scan.findings.length, 3);
  assert.equal(scan.totalEstimatedMonthlyUsd, 74);
  assert.deepEqual(
    scan.findings.map((f) => f.category).sort(),
    ['idle-instance', 'orphaned-eip', 'unattached-ebs'],
  );
});

test('unknown route returns 404', async () => {
  const { deps } = makeDeps();
  const res = await createHandler({ deps })(event('GET', '/api/nope'));
  assert.equal(res.statusCode, 404);
});

test('handler never leaks credentials in responses', async () => {
  const { deps } = makeDeps();
  const res = await createHandler({ deps })(event('GET', '/health'));
  const text = res.body.toLowerCase();
  assert.equal(text.includes('aws_secret_access_key'), false);
  assert.equal(text.includes('aws_access_key_id'), false);
  assert.equal(text.includes('sessiontoken'), false);
  assert.ok(FIXED_NOW instanceof Date);
});
