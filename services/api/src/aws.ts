/**
 * AWS port layer for the OpsPulse API.
 *
 * Design rule: this module NEVER imports an AWS SDK at module scope.
 * SDK packages are resolved lazily inside `createDefaultDeps()` through a
 * non-literal specifier, so the handlers and the safety kernel can be
 * imported and unit-tested on a machine with zero AWS SDK installed and
 * zero credentials. No credentials or secrets are ever hardcoded here;
 * the SDK default provider chain resolves them at runtime.
 */
import { createEc2Scanner } from './finops.ts';
import { createDynamoStore } from './store_dynamo.ts';
import type {
  AwsServiceNode,
  FinOpsFinding,
  IncidentAlert,
  TelemetryMetric,
} from './types.ts';

export interface AuditLogEntry {
  auditId: string;
  workspaceId: string;
  incidentId: string;
  documentName: string;
  targetInstanceIds: string[];
  blastRadiusPercent: number;
  allowed: boolean;
  violations: string[];
  reason: string;
  commandId?: string;
  requestedBy?: string;
  recordedAt: string;
}

export interface ConverseInput {
  modelId: string;
  system: string;
  user: string;
}

export interface SendCommandInput {
  documentName: string;
  instanceIds: string[];
  parameters: Record<string, string[]>;
  comment: string;
}

/** Narrow, fully injectable dependency surface used by the handlers. */
export interface OpsPulseDeps {
  store: {
    listIncidents(workspaceId: string): Promise<IncidentAlert[]>;
    getIncident(workspaceId: string, incidentId: string): Promise<IncidentAlert | undefined>;
    putIncident(incident: IncidentAlert): Promise<void>;
    putAuditLog(entry: AuditLogEntry): Promise<void>;
    getLastExecutedAt(workspaceId: string, documentName: string): Promise<string | undefined>;
    recordExecution(workspaceId: string, documentName: string, at: string): Promise<void>;
    listMetrics(workspaceId: string): Promise<TelemetryMetric[]>;
    listNodes(workspaceId: string): Promise<AwsServiceNode[]>;
  };
  objectStore: { putTelemetry(key: string, body: string): Promise<void> };
  bedrock: { converse(input: ConverseInput): Promise<string> };
  ssm: { sendCommand(input: SendCommandInput): Promise<string> };
  ec2: {
    describeUnattachedVolumes(region: string): Promise<FinOpsFinding[]>;
    describeIdleInstances(region: string): Promise<FinOpsFinding[]>;
    describeOrphanedAddresses(region: string): Promise<FinOpsFinding[]>;
  };
  now(): Date;
  newId(prefix: string): string;
}

export interface OpsPulseEnv {
  incidentsTable?: string;
  auditTable?: string;
  telemetryBucket?: string;
  bedrockModelId?: string;
  region?: string;
  workspaceKey?: string;
}

/** Lazy, non-literal SDK import so bundlers/typecheckers never resolve it eagerly. */
async function lazyImport(pkg: string): Promise<any> {
  const spec = pkg;
  return import(spec);
}

/**
 * Build the production dependency set from environment configuration.
 * All AWS access goes through the SDK default credential provider chain.
 */
export async function createDefaultDeps(env: OpsPulseEnv = {}): Promise<OpsPulseDeps> {
  const region = env.region ?? process.env.AWS_REGION ?? 'ap-south-1';
  const incidentsTable = env.incidentsTable ?? process.env.INCIDENTS_TABLE ?? 'OpsPulse-Incidents';
  const auditTable = env.auditTable ?? process.env.AUDIT_TABLE ?? 'OpsPulse-AuditLogs';
  const telemetryBucket = env.telemetryBucket ?? process.env.TELEMETRY_BUCKET ?? '';

  const ddbMod = await lazyImport('@aws-sdk/client-dynamodb');
  const s3Mod = await lazyImport('@aws-sdk/client-s3');
  const brMod = await lazyImport('@aws-sdk/client-bedrock-runtime');
  const ssmMod = await lazyImport('@aws-sdk/client-ssm');
  const ec2Mod = await lazyImport('@aws-sdk/client-ec2');

  const ddb = new ddbMod.DynamoDBClient({ region });
  const s3 = new s3Mod.S3Client({ region });
  const br = new brMod.BedrockRuntimeClient({ region });
  const ssm = new ssmMod.SSMClient({ region });
  const ec2 = new ec2Mod.EC2Client({ region });
  const now = (): Date => new Date();

  return {
    store: createDynamoStore(ddb, ddbMod, incidentsTable, auditTable),
    objectStore: {
      async putTelemetry(key, body) {
        if (!telemetryBucket) return;
        await s3.send(
          new s3Mod.PutObjectCommand({
            Bucket: telemetryBucket,
            Key: key,
            Body: body,
            ContentType: 'application/json',
          }),
        );
      },
    },
    bedrock: {
      async converse(input) {
        const out = await br.send(
          new brMod.ConverseCommand({
            modelId: input.modelId,
            system: [{ text: input.system }],
            messages: [{ role: 'user', content: [{ text: input.user }] }],
            inferenceConfig: { maxTokens: 700, temperature: 0.1 },
          }),
        );
        const blocks = out.output?.message?.content ?? [];
        return blocks.map((b: any) => b.text ?? '').join('\n').trim();
      },
    },
    ssm: {
      async sendCommand(input) {
        const out = await ssm.send(
          new ssmMod.SendCommandCommand({
            DocumentName: input.documentName,
            InstanceIds: input.instanceIds,
            Parameters: input.parameters,
            Comment: input.comment,
          }),
        );
        return String(out.Command?.CommandId ?? '');
      },
    },
    ec2: createEc2Scanner(ec2, ec2Mod, now),
    now,
    newId: (prefix) =>
      `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`,
  };
}
