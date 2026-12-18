/**
 * Shared in-memory fakes for OpsPulse API tests.
 * No network, no AWS SDK, no credentials.
 */
export const FIXED_NOW = new Date('2026-01-01T00:00:00.000Z');

export function baseRequest(overrides = {}) {
  return {
    workspaceId: 'ws-test',
    incidentId: 'INC-1',
    documentName: 'OpsPulse-RestartService',
    parameters: { service: ['api'] },
    targetInstanceIds: ['i-001'],
    fleetSize: 100,
    targetTags: { env: 'staging' },
    requestedBy: 'tester',
    ...overrides,
  };
}

export function makeIncident(overrides = {}) {
  return {
    id: 'INC-1',
    workspaceId: 'ws-test',
    title: 'Latency spike',
    service: 'Amazon Bedrock',
    severity: 'warning',
    timestamp: FIXED_NOW.toISOString(),
    impact: 'p99 142ms',
    aiRootCause: '',
    suggestedAction: '',
    awsCliCommand: '',
    resolved: false,
    ...overrides,
  };
}

export function makeDeps(overrides = {}) {
  const incidents = new Map();
  const auditLogs = [];
  const executions = new Map();
  const telemetry = [];
  const ssmCalls = [];
  let seq = 0;

  const deps = {
    store: {
      async listIncidents(ws) {
        return [...incidents.values()].filter((i) => i.workspaceId === ws);
      },
      async getIncident(ws, id) {
        return incidents.get(`${ws}::${id}`);
      },
      async putIncident(incident) {
        incidents.set(`${incident.workspaceId}::${incident.id}`, incident);
      },
      async putAuditLog(entry) {
        auditLogs.push(entry);
      },
      async getLastExecutedAt(ws, doc) {
        return executions.get(`${ws}::${doc}`);
      },
      async recordExecution(ws, doc, at) {
        executions.set(`${ws}::${doc}`, at);
      },
      async listMetrics() {
        return [];
      },
      async listNodes() {
        return [];
      },
    },
    objectStore: {
      async putTelemetry(key, body) {
        telemetry.push({ key, body });
      },
    },
    bedrock: {
      async converse() {
        return JSON.stringify({
          rootCause: 'Connection pool exhaustion on inference gateway',
          confidence: 0.91,
          recommendedActions: ['Restart service', 'Raise pool size'],
          suggestedSsmDocument: 'OpsPulse-RestartService',
          blastRadiusPercent: 1,
        });
      },
    },
    ssm: {
      async sendCommand(input) {
        ssmCalls.push(input);
        return 'cmd-12345';
      },
    },
    ec2: {
      async describeUnattachedVolumes(region) {
        return [
          {
            id: 'ebs-1',
            category: 'unattached-ebs',
            resourceId: 'vol-abc',
            region,
            estimatedMonthlyUsd: 8,
            recommendation: 'Snapshot and delete',
            detectedAt: FIXED_NOW.toISOString(),
          },
        ];
      },
      async describeIdleInstances(region) {
        return [
          {
            id: 'ec2-1',
            category: 'idle-instance',
            resourceId: 'i-idle',
            region,
            estimatedMonthlyUsd: 62.4,
            recommendation: 'Stop or rightsize',
            detectedAt: FIXED_NOW.toISOString(),
          },
        ];
      },
      async describeOrphanedAddresses(region) {
        return [
          {
            id: 'eip-1',
            category: 'orphaned-eip',
            resourceId: 'eipalloc-xyz',
            region,
            estimatedMonthlyUsd: 3.6,
            recommendation: 'Release address',
            detectedAt: FIXED_NOW.toISOString(),
          },
        ];
      },
    },
    now: () => FIXED_NOW,
    newId: (prefix) => `${prefix}-${++seq}`,
    ...overrides,
  };
  return { deps, incidents, auditLogs, executions, telemetry, ssmCalls };
}

export function event(method, path, { body, headers, query } = {}) {
  return {
    rawPath: path,
    requestContext: { http: { method, path } },
    headers: headers ?? {},
    queryStringParameters: query,
    body: body === undefined ? null : JSON.stringify(body),
  };
}
