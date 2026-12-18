/**
 * OpsPulse trace ingestor Lambda entrypoint (POST /v1/traces).
 *
 * Thin adapter: delegates to the shared HTTP handler in handlers.ts so the
 * workspace-key validation, S3 telemetry write and anomaly->incident logic
 * live in exactly one place. No AWS SDK is imported at module scope.
 */
import { createHandler } from './handlers.ts';
import type { HttpEvent, HttpResponse } from './types.ts';

const handle = createHandler({
  env: {
    incidentsTable: process.env.INCIDENTS_TABLE,
    auditTable: process.env.AUDIT_TABLE,
    telemetryBucket: process.env.TELEMETRY_BUCKET,
    region: process.env.AWS_REGION,
    // Workspace API key is injected by the stack (NoEcho parameter); never hardcoded.
    workspaceKey: process.env.WORKSPACE_KEY,
  },
});

/** Lambda entrypoint for the dedicated trace-ingestion function. */
export async function handler(event: HttpEvent): Promise<HttpResponse> {
  return handle(event);
}
