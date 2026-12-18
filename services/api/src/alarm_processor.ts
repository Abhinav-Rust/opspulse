/**
 * OpsPulse alarm processor Lambda entrypoint.
 *
 * Invoked by EventBridge on CloudWatch Alarm State Change events. Opens an
 * incident in DynamoDB and writes an audit-log record. Dependency-injected
 * so it can be unit-tested with fakes and zero AWS credentials.
 */
import { createDefaultDeps, type OpsPulseDeps, type OpsPulseEnv } from './aws.ts';

/** Minimal CloudWatch Alarm State Change event shape from EventBridge. */
export interface CloudWatchAlarmEvent {
  source?: string;
  'detail-type'?: string;
  region?: string;
  detail?: {
    alarmName?: string;
    state?: { value?: string; reason?: string };
    trigger?: { metricName?: string; namespace?: string };
  };
}

export interface AlarmProcessorOptions {
  deps?: OpsPulseDeps;
  env?: OpsPulseEnv;
  /** Workspace that owns incidents created by alarms. Defaults to "default". */
  workspaceId?: string;
}

/** Extract the fields OpsPulse cares about from an alarm event. */
export function parseAlarmEvent(event: CloudWatchAlarmEvent): {
  alarmName: string;
  state: string;
  reason: string;
  metricName?: string;
} {
  const detail = event.detail ?? {};
  return {
    alarmName: String(detail.alarmName ?? 'unknown-alarm'),
    state: String(detail.state?.value ?? 'UNKNOWN'),
    reason: String(detail.state?.reason ?? 'no reason provided'),
    metricName: detail.trigger?.metricName,
  };
}

/** Build an injectable alarm processor. */
export function createAlarmProcessor(options: AlarmProcessorOptions = {}) {
  const env = options.env ?? {};
  const workspaceId = options.workspaceId ?? process.env.OPSPULSE_WORKSPACE_ID ?? 'default';
  let depsPromise: Promise<OpsPulseDeps> | undefined;
  const resolveDeps = (): Promise<OpsPulseDeps> => {
    if (options.deps) return Promise.resolve(options.deps);
    if (!depsPromise) depsPromise = createDefaultDeps(env);
    return depsPromise;
  };

  return async function handle(event: CloudWatchAlarmEvent): Promise<{ statusCode: number }> {
    const { alarmName, state, reason, metricName } = parseAlarmEvent(event);
    // Only act on transitions into the ALARM state.
    if (state !== 'ALARM') return { statusCode: 200 };

    const deps = await resolveDeps();
    const now = deps.now();
    const incidentId = deps.newId('INC');

    await deps.store.putIncident({
      id: incidentId,
      workspaceId,
      title: `CloudWatch alarm: ${alarmName}`,
      service: metricName ?? 'cloudwatch',
      severity: 'critical',
      timestamp: now.toISOString(),
      impact: reason,
      aiRootCause: 'Pending Bedrock diagnosis.',
      suggestedAction: 'Run POST /api/incidents/:id/diagnose.',
      awsCliCommand: '',
      resolved: false,
    });

    await deps.store.putAuditLog({
      auditId: deps.newId('AUD'),
      workspaceId,
      incidentId,
      documentName: 'eventbridge-alarm',
      targetInstanceIds: [],
      blastRadiusPercent: 0,
      allowed: false,
      violations: [],
      reason: `alarm ${alarmName} entered ${state}: ${reason}`,
      requestedBy: 'eventbridge',
      recordedAt: now.toISOString(),
    });

    return { statusCode: 200 };
  };
}

/** Default Lambda entrypoint. */
export const handler = createAlarmProcessor();
