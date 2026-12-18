/**
 * OpsPulse HTTP/Lambda handlers (API Gateway HTTP API v2 shape).
 * Every handler is dependency-injected so it can be unit-tested with fakes.
 */
import { createDefaultDeps, type OpsPulseDeps, type OpsPulseEnv } from './aws.ts';
import {
  buildUserPrompt,
  DEFAULT_MODEL_ID,
  fallbackDiagnosis,
  parseDiagnosis,
  SYSTEM_PROMPT,
} from './diagnose.ts';
import { header, parseBody, respond, routeOf, workspaceOf } from './http_util.ts';
import { cooldownKey, describePolicy, evaluateRemediation } from './safety_policy.ts';
import type {
  DiagnosticResult,
  FinOpsScanResult,
  HttpEvent,
  HttpResponse,
  RemediationRequest,
  RemediationResult,
  TracePayload,
} from './types.ts';

/** Anomaly heuristic used by POST /v1/traces. */
export function detectAnomaly(payload: TracePayload): {
  anomalous: boolean;
  metric?: string;
  value?: number;
} {
  for (const m of payload.metrics ?? []) {
    if (typeof m.value === 'number' && Number.isFinite(m.value) && m.value > 90) {
      return { anomalous: true, metric: m.name, value: m.value };
    }
  }
  return { anomalous: false };
}

export interface HandlerOptions {
  /** Full dependency injection. When supplied, no AWS SDK is ever loaded. */
  deps?: OpsPulseDeps;
  env?: OpsPulseEnv;
}

/** Build an injectable request handler. */
export function createHandler(options: HandlerOptions = {}) {
  const env = options.env ?? {};
  let depsPromise: Promise<OpsPulseDeps> | undefined;
  const resolveDeps = (): Promise<OpsPulseDeps> => {
    if (options.deps) return Promise.resolve(options.deps);
    if (!depsPromise) depsPromise = createDefaultDeps(env);
    return depsPromise;
  };

  return async function handle(event: HttpEvent): Promise<HttpResponse> {
    const { method, path } = routeOf(event);
    const deps = await resolveDeps();

    if (method === 'GET' && path === '/health') {
      return respond(200, {
        status: 'ok',
        service: 'opspulse-api',
        version: '1.0.0',
        time: deps.now().toISOString(),
        safetyPolicy: describePolicy(),
      });
    }

    if (method === 'GET' && path === '/api/incidents') {
      return respond(200, { incidents: await deps.store.listIncidents(workspaceOf(event)) });
    }

    if (method === 'GET' && path === '/api/metrics') {
      return respond(200, { metrics: await deps.store.listMetrics(workspaceOf(event)) });
    }

    if (method === 'GET' && path === '/api/nodes') {
      return respond(200, { nodes: await deps.store.listNodes(workspaceOf(event)) });
    }

    if (method === 'POST' && path === '/v1/traces') {
      const key = header(event, 'x-opspulse-workspace-key');
      if (!key) return respond(401, { error: 'missing x-opspulse-workspace-key header' });
      if (env.workspaceKey && key !== env.workspaceKey) {
        return respond(403, { error: 'invalid workspace key' });
      }
      const payload = parseBody<TracePayload>(event);
      if (!payload) return respond(400, { error: 'invalid JSON trace payload' });
      const workspaceId = payload.workspaceId ?? workspaceOf(event);
      const storedAt = `traces/${workspaceId}/${deps.now().toISOString()}.json`;
      await deps.objectStore.putTelemetry(storedAt, JSON.stringify(payload));
      const anomaly = detectAnomaly(payload);
      let incidentId: string | undefined;
      if (anomaly.anomalous) {
        incidentId = deps.newId('INC');
        await deps.store.putIncident({
          id: incidentId,
          workspaceId,
          title: `Anomaly detected on ${anomaly.metric}`,
          service: payload.service ?? 'unknown-service',
          severity: 'warning',
          timestamp: deps.now().toISOString(),
          impact: `${anomaly.metric} reached ${anomaly.value}`,
          aiRootCause: 'Pending Bedrock diagnosis.',
          suggestedAction: 'Run POST /api/incidents/:id/diagnose.',
          awsCliCommand: '',
          resolved: false,
        });
      }
      return respond(202, { accepted: true, storedAt, incidentId, anomaly: anomaly.anomalous });
    }

    const diagnoseMatch = /^\/api\/incidents\/([^/]+)\/diagnose$/.exec(path);
    if (method === 'POST' && diagnoseMatch) {
      const incidentId = decodeURIComponent(diagnoseMatch[1]!);
      const incident = await deps.store.getIncident(workspaceOf(event), incidentId);
      if (!incident) return respond(404, { error: `incident ${incidentId} not found` });
      const modelId = env.bedrockModelId ?? process.env.BEDROCK_MODEL_ID ?? DEFAULT_MODEL_ID;
      let diagnosis: DiagnosticResult;
      try {
        const text = await deps.bedrock.converse({
          modelId,
          system: SYSTEM_PROMPT,
          user: buildUserPrompt(incident),
        });
        diagnosis = parseDiagnosis(text, incident, modelId, deps.now());
      } catch {
        diagnosis = fallbackDiagnosis(incident, deps.now());
      }
      return respond(200, { diagnosis });
    }

    const remediateMatch = /^\/api\/incidents\/([^/]+)\/remediate$/.exec(path);
    if (method === 'POST' && remediateMatch) {
      return remediate(event, deps, decodeURIComponent(remediateMatch[1]!));
    }

    if (method === 'POST' && path === '/api/finops/scan') {
      const region = event.queryStringParameters?.region ?? env.region ?? 'ap-south-1';
      const [ebs, idle, eips] = await Promise.all([
        deps.ec2.describeUnattachedVolumes(region),
        deps.ec2.describeIdleInstances(region),
        deps.ec2.describeOrphanedAddresses(region),
      ]);
      const findings = [...ebs, ...idle, ...eips];
      const scan: FinOpsScanResult = {
        workspaceId: workspaceOf(event),
        scannedAt: deps.now().toISOString(),
        findings,
        totalEstimatedMonthlyUsd:
          Math.round(findings.reduce((sum, f) => sum + f.estimatedMonthlyUsd, 0) * 100) / 100,
        readOnly: true,
      };
      return respond(200, { scan });
    }

    return respond(404, { error: `no route for ${method} ${path}` });
  };
}

/** Safety-gated SSM remediation with DynamoDB audit logging. */
async function remediate(
  event: HttpEvent,
  deps: OpsPulseDeps,
  incidentId: string,
): Promise<HttpResponse> {
  const body = parseBody<Partial<RemediationRequest>>(event);
  if (!body) return respond(400, { error: 'invalid JSON remediation payload' });
  const workspaceId = body.workspaceId ?? workspaceOf(event);
  const request: RemediationRequest = {
    workspaceId,
    incidentId,
    documentName: String(body.documentName ?? ''),
    parameters: body.parameters ?? {},
    targetInstanceIds: Array.isArray(body.targetInstanceIds) ? body.targetInstanceIds : [],
    fleetSize: Number(body.fleetSize ?? 0),
    targetTags: body.targetTags,
    requestedBy: body.requestedBy,
    dryRun: body.dryRun === true,
  };
  const lastExecutedAt = await deps.store.getLastExecutedAt(workspaceId, request.documentName);
  const verdict = evaluateRemediation(request, {
    now: deps.now(),
    lastExecutedAtByKey: lastExecutedAt
      ? { [cooldownKey(workspaceId, request.documentName)]: lastExecutedAt }
      : {},
  });
  const auditLogId = deps.newId('AUD');
  let commandId: string | undefined;
  let status: RemediationResult['status'] = verdict.allowed ? 'executed' : 'blocked';
  if (verdict.allowed && request.dryRun) status = 'dry-run';
  if (verdict.allowed && !request.dryRun) {
    try {
      commandId = await deps.ssm.sendCommand({
        documentName: request.documentName,
        instanceIds: request.targetInstanceIds,
        parameters: request.parameters ?? {},
        comment: `OpsPulse remediation for ${incidentId}`,
      });
      await deps.store.recordExecution(workspaceId, request.documentName, deps.now().toISOString());
    } catch (err) {
      status = 'failed';
      commandId = undefined;
      verdict.reason = `${verdict.reason}; ssm error: ${(err as Error).message}`;
    }
  }
  await deps.store.putAuditLog({
    auditId: auditLogId,
    workspaceId,
    incidentId,
    documentName: request.documentName,
    targetInstanceIds: request.targetInstanceIds,
    blastRadiusPercent: verdict.blastRadiusPercent,
    allowed: verdict.allowed,
    violations: verdict.violations,
    reason: verdict.reason,
    commandId,
    requestedBy: request.requestedBy,
    recordedAt: deps.now().toISOString(),
  });
  const remediation: RemediationResult = {
    incidentId,
    commandId,
    status,
    verdict,
    auditLogId,
    message: verdict.allowed ? 'remediation dispatched' : `blocked: ${verdict.reason}`,
  };
  return respond(verdict.allowed ? 200 : 403, { remediation });
}

/** Default Lambda entrypoint. */
export const handler = createHandler();
