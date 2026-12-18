/**
 * Safety-kernel tests — deterministic guardrail contract.
 * Run: node --test services/api/tests/api.test.mjs
 */
import test from 'node:test';
import assert from 'node:assert/strict';

import {
  ALLOWLISTED_SSM_DOCUMENTS,
  MAX_BLAST_RADIUS_PERCENT,
  POLICY_VERSION,
  VIOLATION,
  computeBlastRadius,
  describePolicy,
  evaluateRemediation,
  hasProtectedTag,
} from '../src/safety_policy.ts';
import { FIXED_NOW, baseRequest } from './fakes.mjs';

test('safety: allowlisted document within blast radius is approved', () => {
  const verdict = evaluateRemediation(baseRequest(), { now: FIXED_NOW });
  assert.equal(verdict.allowed, true);
  assert.deepEqual(verdict.violations, []);
  assert.equal(verdict.blastRadiusPercent, 1);
  assert.equal(verdict.policyVersion, POLICY_VERSION);
});

test('safety: blocks non-allowlisted SSM document', () => {
  const verdict = evaluateRemediation(baseRequest({ documentName: 'AWS-RunShellScript' }), {
    now: FIXED_NOW,
  });
  assert.equal(verdict.allowed, false);
  assert.ok(verdict.violations.includes(VIOLATION.DOCUMENT_NOT_ALLOWLISTED));
  assert.match(verdict.reason, /not on the allowlist/);
});

test('safety: blocks protected env=prod-locked tag', () => {
  const verdict = evaluateRemediation(
    baseRequest({ targetTags: { env: 'prod-locked', team: 'core' } }),
    { now: FIXED_NOW },
  );
  assert.equal(verdict.allowed, false);
  assert.ok(verdict.violations.includes(VIOLATION.PROTECTED_TAG));
});

test('safety: protected tag match is case-insensitive and whitespace tolerant', () => {
  assert.equal(hasProtectedTag({ ' ENV ': ' PROD-LOCKED ' }), true);
  assert.equal(hasProtectedTag({ env: 'prod' }), false);
  assert.equal(hasProtectedTag(undefined), false);
});

test('safety: blocks blast radius above the 10% cap', () => {
  const verdict = evaluateRemediation(
    baseRequest({
      targetInstanceIds: Array.from({ length: 11 }, (_, i) => `i-${i}`),
      fleetSize: 100,
    }),
    { now: FIXED_NOW },
  );
  assert.equal(verdict.allowed, false);
  assert.ok(verdict.violations.includes(VIOLATION.BLAST_RADIUS_EXCEEDED));
  assert.equal(verdict.blastRadiusPercent, 11);
});

test('safety: exactly 10% blast radius is allowed (boundary)', () => {
  const verdict = evaluateRemediation(
    baseRequest({
      targetInstanceIds: Array.from({ length: 10 }, (_, i) => `i-${i}`),
      fleetSize: 100,
    }),
    { now: FIXED_NOW },
  );
  assert.equal(verdict.allowed, true);
  assert.equal(verdict.blastRadiusPercent, MAX_BLAST_RADIUS_PERCENT);
});

test('safety: blocks active cooldown window', () => {
  const verdict = evaluateRemediation(baseRequest(), {
    now: new Date('2026-01-01T00:01:00.000Z'),
    lastExecutedAtByKey: { 'ws-test::OpsPulse-RestartService': '2026-01-01T00:00:00.000Z' },
  });
  assert.equal(verdict.allowed, false);
  assert.ok(verdict.violations.includes(VIOLATION.COOLDOWN_ACTIVE));
});

test('safety: cooldown expires after 300s', () => {
  const verdict = evaluateRemediation(baseRequest(), {
    now: new Date('2026-01-01T00:06:00.000Z'),
    lastExecutedAtByKey: { 'ws-test::OpsPulse-RestartService': '2026-01-01T00:00:00.000Z' },
  });
  assert.equal(verdict.allowed, true);
});

test('safety: rejects shell-injection characters in parameters', () => {
  const verdict = evaluateRemediation(baseRequest({ parameters: { service: ['api; rm -rf /'] } }), {
    now: FIXED_NOW,
  });
  assert.equal(verdict.allowed, false);
  assert.ok(verdict.violations.includes(VIOLATION.UNSAFE_PARAMETER));
});

test('safety: fail-closed on zero fleet size and empty targets', () => {
  const verdict = evaluateRemediation(baseRequest({ fleetSize: 0, targetInstanceIds: [] }), {
    now: FIXED_NOW,
  });
  assert.equal(verdict.allowed, false);
  assert.ok(verdict.violations.includes(VIOLATION.INVALID_FLEET_SIZE));
  assert.ok(verdict.violations.includes(VIOLATION.INVALID_TARGETS));
});

test('safety: blast radius helper clamps to 0..100', () => {
  assert.equal(computeBlastRadius(1, 100), 1);
  assert.equal(computeBlastRadius(5, 0), 100);
  assert.equal(computeBlastRadius(200, 100), 100);
});

test('safety: policy description exposes no secrets', () => {
  const described = describePolicy();
  assert.equal(described.maxBlastRadiusPercent, MAX_BLAST_RADIUS_PERCENT);
  assert.deepEqual(described.allowlistedDocuments, [...ALLOWLISTED_SSM_DOCUMENTS]);
  assert.equal(JSON.stringify(described).toLowerCase().includes('secret'), false);
});
