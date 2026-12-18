/**
 * OpsPulse deterministic pre-execution safety kernel.
 *
 * Mirrors the formal Ada/SPARK + Lustre safety-kernel contract:
 *   - total function: every input yields a verdict, never throws
 *   - pure: no I/O, no clock reads, no randomness (time is injected)
 *   - fail-closed: unknown document, unknown tag state, or bad arithmetic
 *     all resolve to `allowed: false`
 *
 * Contract (SPARK-style):
 *   Pre  => request.targetInstanceIds'Length >= 0 and request.fleetSize >= 0
 *   Post => (result.allowed = True) =
 *             (result.violations'Length = 0)
 *   Post => result.blastRadiusPercent in 0.0 .. 100.0
 */
import type { RemediationRequest, SafetyVerdict } from './types.ts';

export const POLICY_VERSION = 'opspulse-safety-kernel/1.0.0';

/** Only these SSM documents may ever be executed. Everything else is denied. */
export const ALLOWLISTED_SSM_DOCUMENTS: readonly string[] = Object.freeze([
  'OpsPulse-RestartService',
  'OpsPulse-RotateLogs',
  'OpsPulse-FlushCache',
  'OpsPulse-ScaleAsgDesiredCapacity',
  'OpsPulse-CollectDiagnostics',
]);

export const PROTECTED_TAG_KEY = 'env';
export const PROTECTED_TAG_VALUE = 'prod-locked';
export const MAX_BLAST_RADIUS_PERCENT = 10;
export const COOLDOWN_SECONDS = 300;

/** Machine-readable denial codes. */
export const VIOLATION = Object.freeze({
  DOCUMENT_NOT_ALLOWLISTED: 'DOCUMENT_NOT_ALLOWLISTED',
  PROTECTED_TAG: 'PROTECTED_TAG',
  BLAST_RADIUS_EXCEEDED: 'BLAST_RADIUS_EXCEEDED',
  COOLDOWN_ACTIVE: 'COOLDOWN_ACTIVE',
  INVALID_TARGETS: 'INVALID_TARGETS',
  INVALID_FLEET_SIZE: 'INVALID_FLEET_SIZE',
  UNSAFE_PARAMETER: 'UNSAFE_PARAMETER',
} as const);

export type ViolationCode = (typeof VIOLATION)[keyof typeof VIOLATION];

/** Injected, deterministic evaluation context. */
export interface SafetyContext {
  /** Evaluation instant. Defaults to epoch 0 so the kernel stays pure. */
  now?: Date;
  /** Map of `${workspaceId}::${documentName}` -> ISO timestamp of last run. */
  lastExecutedAtByKey?: Record<string, string>;
}

const UNSAFE_PARAMETER_PATTERN = /[;&|`$><\n\r\0]|\$\(/;

/** Cooldown ledger key. */
export function cooldownKey(workspaceId: string, documentName: string): string {
  return `${workspaceId}::${documentName}`;
}

/** True when the target carries the protected `env=prod-locked` tag. */
export function hasProtectedTag(tags?: Record<string, string>): boolean {
  if (!tags) return false;
  for (const [key, value] of Object.entries(tags)) {
    if (key.trim().toLowerCase() === PROTECTED_TAG_KEY) {
      if (String(value).trim().toLowerCase() === PROTECTED_TAG_VALUE) return true;
    }
  }
  return false;
}

/** Blast radius as a percentage of the fleet, clamped to 0..100. */
export function computeBlastRadius(targetCount: number, fleetSize: number): number {
  if (!Number.isFinite(targetCount) || !Number.isFinite(fleetSize)) return 100;
  if (fleetSize <= 0) return 100;
  const pct = (targetCount / fleetSize) * 100;
  if (!Number.isFinite(pct)) return 100;
  return Math.min(100, Math.max(0, Math.round(pct * 100) / 100));
}

function validateParameters(params?: Record<string, string[]>): boolean {
  if (!params) return true;
  for (const [key, values] of Object.entries(params)) {
    if (!/^[A-Za-z0-9_.-]+$/.test(key)) return false;
    if (!Array.isArray(values)) return false;
    for (const value of values) {
      if (typeof value !== 'string') return false;
      if (UNSAFE_PARAMETER_PATTERN.test(value)) return false;
    }
  }
  return true;
}

function cooldownActive(
  request: RemediationRequest,
  context: SafetyContext,
): boolean {
  const ledger = context.lastExecutedAtByKey;
  if (!ledger) return false;
  const last = ledger[cooldownKey(request.workspaceId, request.documentName)];
  if (!last) return false;
  const lastMs = Date.parse(last);
  if (Number.isNaN(lastMs)) return true; // fail-closed on unparseable history
  const nowMs = (context.now ?? new Date(0)).getTime();
  return nowMs - lastMs < COOLDOWN_SECONDS * 1000;
}

/**
 * Deterministic guardrail. Total, pure, fail-closed.
 * Returns a verdict; never throws for any input shape.
 */
export function evaluateRemediation(
  request: RemediationRequest,
  context: SafetyContext = {},
): SafetyVerdict {
  const violations: string[] = [];
  const reasons: string[] = [];

  const targets = Array.isArray(request?.targetInstanceIds)
    ? Array.from(new Set(request.targetInstanceIds.filter((t) => typeof t === 'string' && t.length > 0)))
    : [];
  const fleetSize = Number(request?.fleetSize);
  const blastRadiusPercent = computeBlastRadius(targets.length, fleetSize);

  // 1. Allowlisted SSM documents only.
  if (!ALLOWLISTED_SSM_DOCUMENTS.includes(request?.documentName)) {
    violations.push(VIOLATION.DOCUMENT_NOT_ALLOWLISTED);
    reasons.push(`SSM document "${request?.documentName}" is not on the allowlist`);
  }

  // 2. Protected tag check (env=prod-locked).
  if (hasProtectedTag(request?.targetTags)) {
    violations.push(VIOLATION.PROTECTED_TAG);
    reasons.push(`target carries protected tag ${PROTECTED_TAG_KEY}=${PROTECTED_TAG_VALUE}`);
  }

  // 3. Blast radius cap.
  if (!Number.isFinite(fleetSize) || fleetSize <= 0) {
    violations.push(VIOLATION.INVALID_FLEET_SIZE);
    reasons.push('fleetSize must be a positive number');
  } else if (blastRadiusPercent > MAX_BLAST_RADIUS_PERCENT) {
    violations.push(VIOLATION.BLAST_RADIUS_EXCEEDED);
    reasons.push(
      `blast radius ${blastRadiusPercent}% exceeds cap of ${MAX_BLAST_RADIUS_PERCENT}%`,
    );
  }

  // 4. Target sanity.
  if (targets.length === 0) {
    violations.push(VIOLATION.INVALID_TARGETS);
    reasons.push('at least one target instance id is required');
  } else if (Number.isFinite(fleetSize) && targets.length > fleetSize) {
    violations.push(VIOLATION.INVALID_TARGETS);
    reasons.push('target count exceeds fleet size');
  }

  // 5. Parameter injection guard.
  if (!validateParameters(request?.parameters)) {
    violations.push(VIOLATION.UNSAFE_PARAMETER);
    reasons.push('parameters contain disallowed characters or malformed keys');
  }

  // 6. Cooldown.
  if (cooldownActive(request, context)) {
    violations.push(VIOLATION.COOLDOWN_ACTIVE);
    reasons.push(`cooldown of ${COOLDOWN_SECONDS}s is still active for this document`);
  }

  const allowed = violations.length === 0;
  return {
    allowed,
    violations,
    reason: allowed
      ? `approved: ${request.documentName} on ${targets.length}/${fleetSize} targets (${blastRadiusPercent}% blast radius)`
      : reasons.join('; '),
    blastRadiusPercent,
    evaluatedAt: (context.now ?? new Date(0)).toISOString(),
    policyVersion: POLICY_VERSION,
  };
}

/** Public, non-sensitive description of the active policy (for GET /health). */
export function describePolicy(): Record<string, unknown> {
  return {
    policyVersion: POLICY_VERSION,
    allowlistedDocuments: [...ALLOWLISTED_SSM_DOCUMENTS],
    protectedTag: `${PROTECTED_TAG_KEY}=${PROTECTED_TAG_VALUE}`,
    maxBlastRadiusPercent: MAX_BLAST_RADIUS_PERCENT,
    cooldownSeconds: COOLDOWN_SECONDS,
  };
}
