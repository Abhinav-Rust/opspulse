/**
 * OpsPulse API shared types (Stage 1-3).
 * Mirrors the frontend vocabulary in src/types.ts so the SPA and the
 * serverless API speak one contract.
 */

export type Severity = 'critical' | 'warning' | 'info' | 'resolved';
export type HealthStatus = 'healthy' | 'warning' | 'critical';
export type NodeStatus = 'healthy' | 'degraded' | 'error';

export type ServiceType =
  | 'EC2 Cluster'
  | 'Amazon Bedrock'
  | 'DynamoDB'
  | 'Amazon S3'
  | 'AWS Lambda'
  | 'CloudFront';

/** A single incident surfaced in the feed. */
export interface IncidentAlert {
  id: string;
  workspaceId: string;
  title: string;
  service: string;
  severity: Severity;
  timestamp: string;
  impact: string;
  aiRootCause: string;
  suggestedAction: string;
  awsCliCommand: string;
  resolved: boolean;
  /** Optional resource targets used by the remediation guardrail. */
  targetResourceIds?: string[];
  /** Optional tags of the primary target, used for protected-tag checks. */
  targetTags?: Record<string, string>;
}

/** A telemetry metric point rendered by the dashboard cards. */
export interface TelemetryMetric {
  id: string;
  name: string;
  value: string;
  unit: string;
  change: string;
  trend: 'up' | 'down' | 'stable';
  status: HealthStatus;
  history: number[];
}

/** A node in the AWS service topology mesh. */
export interface AwsServiceNode {
  id: string;
  name: string;
  serviceType: ServiceType;
  region: string;
  status: NodeStatus;
  latencyMs: number;
  uptime: string;
  utilization: number;
  instances?: number;
}

/** Result of an Amazon Bedrock Converse root-cause analysis. */
export interface DiagnosticResult {
  incidentId: string;
  modelId: string;
  rootCause: string;
  confidence: number;
  recommendedActions: string[];
  suggestedSsmDocument?: string;
  suggestedSsmParameters?: Record<string, string[]>;
  blastRadiusPercent: number;
  generatedAt: string;
  source: 'bedrock-converse' | 'deterministic-fallback';
}

/** Request body for POST /api/incidents/:id/remediate. */
export interface RemediationRequest {
  workspaceId: string;
  incidentId: string;
  /** SSM document name, e.g. "OpsPulse-RestartService". */
  documentName: string;
  parameters?: Record<string, string[]>;
  /** Instance ids targeted by the run command. */
  targetInstanceIds: string[];
  /** Total fleet size, used to compute blast radius. */
  fleetSize: number;
  /** Tags of every targeted resource (union) for protected-tag checks. */
  targetTags?: Record<string, string>;
  /** Caller-supplied idempotency key. */
  requestedBy?: string;
  dryRun?: boolean;
}

/** Deterministic guardrail verdict. */
export interface SafetyVerdict {
  allowed: boolean;
  /** Machine-readable denial codes; empty when allowed. */
  violations: string[];
  /** Human-readable explanation for the audit log. */
  reason: string;
  blastRadiusPercent: number;
  evaluatedAt: string;
  policyVersion: string;
}

/** Result of a safety-gated SSM remediation. */
export interface RemediationResult {
  incidentId: string;
  commandId?: string;
  status: 'executed' | 'blocked' | 'dry-run' | 'failed';
  verdict: SafetyVerdict;
  auditLogId: string;
  message: string;
}

/** A single FinOps cost-optimization finding. */
export interface FinOpsFinding {
  id: string;
  category: 'unattached-ebs' | 'idle-instance' | 'orphaned-eip';
  resourceId: string;
  region: string;
  estimatedMonthlyUsd: number;
  recommendation: string;
  detectedAt: string;
}

/** Aggregated FinOps scan response. */
export interface FinOpsScanResult {
  workspaceId: string;
  scannedAt: string;
  findings: FinOpsFinding[];
  totalEstimatedMonthlyUsd: number;
  readOnly: true;
}

/** Minimal API Gateway HTTP API (v2) event shape. */
export interface HttpEvent {
  rawPath?: string;
  path?: string;
  requestContext?: {
    http?: { method?: string; path?: string };
    requestId?: string;
  };
  headers?: Record<string, string | undefined>;
  queryStringParameters?: Record<string, string | undefined>;
  body?: string | null;
  isBase64Encoded?: boolean;
  pathParameters?: Record<string, string | undefined>;
}

/** Minimal API Gateway HTTP API (v2) response shape. */
export interface HttpResponse {
  statusCode: number;
  headers: Record<string, string>;
  body: string;
}

/** OTLP-style trace payload accepted by POST /v1/traces. */
export interface TracePayload {
  workspaceId?: string;
  service?: string;
  resourceSpans?: Array<{
    resource?: { attributes?: Array<{ key: string; value?: Record<string, unknown> }> };
    scopeSpans?: Array<{
      spans?: Array<{
        name?: string;
        startTimeUnixNano?: string;
        endTimeUnixNano?: string;
        attributes?: Array<{ key: string; value?: Record<string, unknown> }>;
      }>;
    }>;
  }>;
  metrics?: Array<{ name: string; value: number; unit?: string }>;
}
