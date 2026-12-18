/**
 * Amazon Bedrock Converse root-cause analysis helpers.
 */
import type { DiagnosticResult, IncidentAlert } from './types.ts';

export const SYSTEM_PROMPT =
  'You are OpsPulse, an AWS SRE diagnostic engine. Reply with strict JSON: ' +
  '{"rootCause":string,"confidence":number,"recommendedActions":string[],' +
  '"suggestedSsmDocument":string,"blastRadiusPercent":number}. No prose.';

export const DEFAULT_MODEL_ID = 'amazon.nova-lite-v1:0';

/** Deterministic, credential-free fallback used when Bedrock is unavailable. */
export function fallbackDiagnosis(incident: IncidentAlert, now: Date): DiagnosticResult {
  return {
    incidentId: incident.id,
    modelId: 'deterministic-fallback',
    rootCause: incident.aiRootCause || 'Insufficient telemetry to determine root cause.',
    confidence: 0.4,
    recommendedActions: incident.suggestedAction ? [incident.suggestedAction] : [],
    blastRadiusPercent: 0,
    generatedAt: now.toISOString(),
    source: 'deterministic-fallback',
  };
}

/** Parse the model's JSON reply; fall back deterministically on any malformation. */
export function parseDiagnosis(
  text: string,
  incident: IncidentAlert,
  modelId: string,
  now: Date,
): DiagnosticResult {
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start >= 0 && end > start) {
    try {
      const parsed = JSON.parse(text.slice(start, end + 1)) as Record<string, unknown>;
      return {
        incidentId: incident.id,
        modelId,
        rootCause: String(parsed.rootCause ?? incident.aiRootCause ?? 'unknown'),
        confidence: Number(parsed.confidence ?? 0.7),
        recommendedActions: Array.isArray(parsed.recommendedActions)
          ? parsed.recommendedActions.map(String)
          : [],
        suggestedSsmDocument: parsed.suggestedSsmDocument
          ? String(parsed.suggestedSsmDocument)
          : undefined,
        blastRadiusPercent: Number(parsed.blastRadiusPercent ?? 0),
        generatedAt: now.toISOString(),
        source: 'bedrock-converse',
      };
    } catch {
      /* fall through to deterministic fallback */
    }
  }
  return fallbackDiagnosis(incident, now);
}

/** Prompt payload describing the incident to the model. */
export function buildUserPrompt(incident: IncidentAlert): string {
  return JSON.stringify({
    title: incident.title,
    service: incident.service,
    severity: incident.severity,
    impact: incident.impact,
  });
}
