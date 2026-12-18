/**
 * OpsPulse typed API client. Targets the deployed serverless backend when
 * `VITE_OPSPULSE_API_URL` is set at build time, and transparently falls back to
 * the client-side Demo Sandbox when unset (the default for static Amplify
 * visitors on opspulse.in). Contract: services/api/src/handlers.ts.
 */
import { INITIAL_INCIDENTS } from '../data/mockData';
import type { IncidentAlert } from '../types';

export type ApiMode = 'live' | 'sandbox';

/** Normalized API Gateway base URL, or '' when running in Demo Sandbox mode. */
export const API_BASE_URL: string = String(
  (import.meta.env.VITE_OPSPULSE_API_URL as string | undefined) ?? '',
).trim().replace(/\/+$/, '');

export const DEFAULT_WORKSPACE_ID = 'demo-workspace';
export const DEFAULT_SSM_DOCUMENT = 'OpsPulse-RestartService';

/** Deterministic safety-kernel constants (mirrors services/api/src/safety_policy.ts). */
export const SAFETY_KERNEL_GATE = {
  policyVersion: 'opspulse-safety-kernel/1.0.0',
  maxBlastRadiusPercent: 10,
  protectedTag: 'env=prod-locked',
  cooldownSeconds: 300,
  allowlistedDocuments: [
    'OpsPulse-RestartService', 'OpsPulse-RotateLogs', 'OpsPulse-FlushCache',
    'OpsPulse-ScaleAsgDesiredCapacity', 'OpsPulse-CollectDiagnostics',
  ],
} as const;

export const getApiMode = (): ApiMode => (API_BASE_URL ? 'live' : 'sandbox');
export const isLiveApiEnabled = (): boolean => getApiMode() === 'live';

export interface DiagnosticResult {
  incidentId: string; modelId: string; rootCause: string; confidence: number;
  recommendedActions: string[]; suggestedSsmDocument?: string; blastRadiusPercent: number;
  generatedAt: string; source: 'bedrock-converse' | 'deterministic-fallback' | 'sandbox-simulation';
}
export interface SafetyVerdict {
  allowed: boolean; violations: string[]; reason: string;
  blastRadiusPercent: number; evaluatedAt: string; policyVersion: string;
}
export interface RemediationResult {
  incidentId: string; commandId?: string; auditLogId: string; message: string;
  status: 'executed' | 'blocked' | 'dry-run' | 'failed' | 'simulated'; verdict: SafetyVerdict;
}
export interface FinOpsFinding {
  id: string; category: 'unattached-ebs' | 'idle-instance' | 'orphaned-eip';
  resourceId: string; region: string; estimatedMonthlyUsd: number;
  recommendation: string; detectedAt: string;
}
export interface FinOpsScanResult {
  workspaceId: string; scannedAt: string; findings: FinOpsFinding[];
  totalEstimatedMonthlyUsd: number; readOnly: true;
}
/** Caller overrides; defaults keep the request inside the safety gate. */
export interface RemediationOptions {
  documentName?: string; parameters?: Record<string, string[]>;
  targetInstanceIds?: string[]; fleetSize?: number;
  targetTags?: Record<string, string>; requestedBy?: string; dryRun?: boolean;
}
export class ApiError extends Error {
  status: number; body: unknown;
  constructor(message: string, status: number, body: unknown) {
    super(message); this.name = 'ApiError'; this.status = status; this.body = body;
  }
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`${API_BASE_URL}${path}`, {
    ...init,
    headers: { 'content-type': 'application/json', ...(init?.headers ?? {}) },
  });
  const text = await res.text();
  const body: unknown = text ? JSON.parse(text) : {};
  if (!res.ok) {
    const message = (body as { error?: string }).error ?? `OpsPulse API ${res.status} on ${path}`;
    throw new ApiError(message, res.status, body);
  }
  return body as T;
}

/** GET /api/incidents — falls back to the seeded Demo Sandbox feed. */
export async function getIncidents(): Promise<IncidentAlert[]> {
  if (!isLiveApiEnabled()) return INITIAL_INCIDENTS;
  const data = await request<{ incidents: IncidentAlert[] }>('/api/incidents');
  return Array.isArray(data.incidents) ? data.incidents : [];
}

/** POST /api/incidents/:id/diagnose — Bedrock Converse root-cause analysis. */
export async function diagnoseIncident(incident: IncidentAlert): Promise<DiagnosticResult> {
  if (!isLiveApiEnabled()) return sandboxDiagnosis(incident);
  const data = await request<{ diagnosis: DiagnosticResult }>(
    `/api/incidents/${encodeURIComponent(incident.id)}/diagnose`,
    { method: 'POST', body: JSON.stringify({ workspaceId: DEFAULT_WORKSPACE_ID }) },
  );
  return data.diagnosis;
}

/** POST /api/incidents/:id/remediate — safety-gated SSM run command. */
export async function remediateIncident(
  incident: IncidentAlert,
  options: RemediationOptions = {},
): Promise<RemediationResult> {
  const payload = {
    workspaceId: DEFAULT_WORKSPACE_ID,
    documentName: options.documentName ?? DEFAULT_SSM_DOCUMENT,
    parameters: options.parameters ?? {},
    targetInstanceIds: options.targetInstanceIds ?? ['i-opspulse-demo-0001'],
    fleetSize: options.fleetSize ?? 12,
    targetTags: options.targetTags,
    requestedBy: options.requestedBy ?? 'opspulse-console',
    dryRun: options.dryRun === true,
  };
  if (!isLiveApiEnabled()) return sandboxRemediation(incident, payload);
  try {
    const data = await request<{ remediation: RemediationResult }>(
      `/api/incidents/${encodeURIComponent(incident.id)}/remediate`,
      { method: 'POST', body: JSON.stringify(payload) },
    );
    return data.remediation;
  } catch (err) {
    // A blocked remediation returns HTTP 403 but still carries a usable verdict.
    if (err instanceof ApiError && err.status === 403) {
      const blocked = (err.body as { remediation?: RemediationResult }).remediation;
      if (blocked) return blocked;
    }
    throw err;
  }
}

/** POST /api/finops/scan — read-only idle-resource cost scan. */
export async function scanFinOps(region = 'ap-south-1'): Promise<FinOpsScanResult> {
  if (!isLiveApiEnabled()) return sandboxFinOpsScan(region);
  const data = await request<{ scan: FinOpsScanResult }>(
    `/api/finops/scan?region=${encodeURIComponent(region)}`,
    { method: 'POST', body: JSON.stringify({ workspaceId: DEFAULT_WORKSPACE_ID }) },
  );
  return data.scan;
}
function sandboxDiagnosis(incident: IncidentAlert): DiagnosticResult {
  return {
    incidentId: incident.id, modelId: 'opspulse-sandbox-simulator',
    rootCause: incident.aiRootCause, confidence: 0.98,
    recommendedActions: [incident.suggestedAction],
    suggestedSsmDocument: DEFAULT_SSM_DOCUMENT, blastRadiusPercent: 8.33,
    generatedAt: new Date().toISOString(), source: 'sandbox-simulation',
  };
}

/** Local mirror of the deterministic safety kernel, used only in Sandbox mode. */
type GateInput = { documentName: string; targetInstanceIds: string[]; fleetSize: number; targetTags?: Record<string, string> };
function evaluateSandboxGate(payload: GateInput): SafetyVerdict {
  const violations: string[] = [];
  const reasons: string[] = [];
  const targets = Array.from(new Set(payload.targetInstanceIds.filter((t) => t.length > 0)));
  const fleetSize = payload.fleetSize;
  const blast = fleetSize > 0 ? Math.min(100, Math.round((targets.length / fleetSize) * 10000) / 100) : 100;
  const allowlist: readonly string[] = SAFETY_KERNEL_GATE.allowlistedDocuments;
  const deny = (code: string, why: string) => { violations.push(code); reasons.push(why); };

  if (!allowlist.includes(payload.documentName)) {
    deny('DOCUMENT_NOT_ALLOWLISTED', `SSM document "${payload.documentName}" is not on the allowlist`);
  }
  const prodLocked = Object.entries(payload.targetTags ?? {}).some(
    ([k, v]) => k.trim().toLowerCase() === 'env' && String(v).trim().toLowerCase() === 'prod-locked',
  );
  if (prodLocked) deny('PROTECTED_TAG', `target carries protected tag ${SAFETY_KERNEL_GATE.protectedTag}`);
  if (fleetSize <= 0) deny('INVALID_FLEET_SIZE', 'fleetSize must be a positive number');
  else if (blast > SAFETY_KERNEL_GATE.maxBlastRadiusPercent) {
    deny('BLAST_RADIUS_EXCEEDED', `blast radius ${blast}% exceeds cap of ${SAFETY_KERNEL_GATE.maxBlastRadiusPercent}%`);
  }
  if (targets.length === 0) deny('INVALID_TARGETS', 'at least one target instance id is required');

  const allowed = violations.length === 0;
  return {
    allowed, violations, blastRadiusPercent: blast,
    reason: allowed
      ? `approved: ${payload.documentName} on ${targets.length}/${fleetSize} targets (${blast}% blast radius)`
      : reasons.join('; '),
    evaluatedAt: new Date().toISOString(), policyVersion: SAFETY_KERNEL_GATE.policyVersion,
  };
}

function sandboxRemediation(incident: IncidentAlert, payload: GateInput): RemediationResult {
  const verdict = evaluateSandboxGate(payload);
  const stamp = Date.now().toString(36).toUpperCase();
  return {
    incidentId: incident.id, verdict, auditLogId: `AUD-SANDBOX-${stamp}`,
    commandId: verdict.allowed ? `sandbox-cmd-${stamp}` : undefined,
    status: verdict.allowed ? 'simulated' : 'blocked',
    message: verdict.allowed
      ? 'sandbox simulation dispatched (no AWS resources changed)'
      : `blocked: ${verdict.reason}`,
  };
}

function sandboxFinOpsScan(region: string): FinOpsScanResult {
  const detectedAt = new Date().toISOString();
  const rows: Array<[FinOpsFinding['category'], string, number, string]> = [
    ['unattached-ebs', 'vol-0demo1a2b3c4d5e6f', 46.0, 'Snapshot and delete unattached gp3 volume.'],
    ['idle-instance', 'i-0demo9f8e7d6c5b4a', 118.4, 'Stop or rightsize idle EC2 instance (<2% CPU over 14 days).'],
    ['orphaned-eip', 'eipalloc-0demo7c6b5a4', 3.6, 'Release Elastic IP not associated with any resource.'],
  ];
  const findings: FinOpsFinding[] = rows.map(([category, resourceId, usd, recommendation], i) => ({
    id: `FINOPS-SANDBOX-${i + 1}`, category, resourceId, region,
    estimatedMonthlyUsd: usd, recommendation, detectedAt,
  }));
  return {
    workspaceId: DEFAULT_WORKSPACE_ID, scannedAt: detectedAt, findings, readOnly: true,
    totalEstimatedMonthlyUsd: Math.round(findings.reduce((s, f) => s + f.estimatedMonthlyUsd, 0) * 100) / 100,
  };
}
