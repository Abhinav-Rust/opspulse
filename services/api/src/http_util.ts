/**
 * Small HTTP helpers shared by the OpsPulse handlers.
 */
import type { HttpEvent, HttpResponse } from './types.ts';

export const JSON_HEADERS: Record<string, string> = {
  'content-type': 'application/json',
  'cache-control': 'no-store',
};

export function respond(statusCode: number, payload: unknown): HttpResponse {
  return { statusCode, headers: JSON_HEADERS, body: JSON.stringify(payload) };
}

export function header(event: HttpEvent, name: string): string | undefined {
  const target = name.toLowerCase();
  for (const [k, v] of Object.entries(event.headers ?? {})) {
    if (k.toLowerCase() === target) return v;
  }
  return undefined;
}

export function parseBody<T>(event: HttpEvent): T | undefined {
  if (!event.body) return undefined;
  const raw = event.isBase64Encoded
    ? Buffer.from(event.body, 'base64').toString('utf8')
    : event.body;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return undefined;
  }
}

export function routeOf(event: HttpEvent): { method: string; path: string } {
  const method = (event.requestContext?.http?.method ?? 'GET').toUpperCase();
  const path = event.rawPath ?? event.requestContext?.http?.path ?? event.path ?? '/';
  return { method, path: path.replace(/\/+$/, '') || '/' };
}

export function workspaceOf(event: HttpEvent): string {
  return (
    header(event, 'x-opspulse-workspace-id') ??
    event.queryStringParameters?.workspaceId ??
    'default'
  );
}
