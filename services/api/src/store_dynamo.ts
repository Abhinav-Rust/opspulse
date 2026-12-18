/**
 * DynamoDB-backed store adapter for OpsPulse.
 * Receives an already-constructed client + module namespace so this file
 * has no static AWS SDK import and stays unit-testable.
 */
import type { AuditLogEntry, OpsPulseDeps } from './aws.ts';
import type { AwsServiceNode, IncidentAlert, TelemetryMetric } from './types.ts';

type Store = OpsPulseDeps['store'];

function jsonAttr(value: unknown): { S: string } {
  return { S: JSON.stringify(value) };
}

function parseAttr<T>(item: Record<string, any> | undefined, key: string): T | undefined {
  const raw = item?.[key]?.S;
  if (typeof raw !== 'string') return undefined;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return undefined;
  }
}

export function createDynamoStore(
  ddb: any,
  ddbMod: any,
  incidentsTable: string,
  auditTable: string,
): Store {
  const put = async (table: string, item: Record<string, unknown>): Promise<void> => {
    await ddb.send(new ddbMod.PutItemCommand({ TableName: table, Item: item }));
  };

  const query = async (table: string, workspaceId: string): Promise<any[]> => {
    const out = await ddb.send(
      new ddbMod.QueryCommand({
        TableName: table,
        KeyConditionExpression: 'workspaceId = :w',
        ExpressionAttributeValues: { ':w': { S: workspaceId } },
      }),
    );
    return out.Items ?? [];
  };

  return {
    async listIncidents(workspaceId) {
      const items = await query(incidentsTable, workspaceId);
      return items
        .map((i) => parseAttr<IncidentAlert>(i, 'payload'))
        .filter((i): i is IncidentAlert => Boolean(i));
    },
    async getIncident(workspaceId, incidentId) {
      const out = await ddb.send(
        new ddbMod.GetItemCommand({
          TableName: incidentsTable,
          Key: { workspaceId: { S: workspaceId }, incidentId: { S: incidentId } },
        }),
      );
      return parseAttr<IncidentAlert>(out.Item, 'payload');
    },
    async putIncident(incident) {
      await put(incidentsTable, {
        workspaceId: { S: incident.workspaceId },
        incidentId: { S: incident.id },
        payload: jsonAttr(incident),
      });
    },
    async putAuditLog(entry: AuditLogEntry) {
      await put(auditTable, {
        workspaceId: { S: entry.workspaceId },
        auditId: { S: entry.auditId },
        payload: jsonAttr(entry),
      });
    },
    async getLastExecutedAt(workspaceId, documentName) {
      const out = await ddb.send(
        new ddbMod.GetItemCommand({
          TableName: auditTable,
          Key: {
            workspaceId: { S: workspaceId },
            auditId: { S: `cooldown#${documentName}` },
          },
        }),
      );
      return out.Item?.executedAt?.S;
    },
    async recordExecution(workspaceId, documentName, at) {
      await put(auditTable, {
        workspaceId: { S: workspaceId },
        auditId: { S: `cooldown#${documentName}` },
        executedAt: { S: at },
      });
    },
    async listMetrics(): Promise<TelemetryMetric[]> {
      return [];
    },
    async listNodes(): Promise<AwsServiceNode[]> {
      return [];
    },
  };
}
