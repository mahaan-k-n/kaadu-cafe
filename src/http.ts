export class HttpError extends Error {
  status: number; code: string; extra?: Record<string, unknown>;
  constructor(status: number, code: string, message: string, extra?: Record<string, unknown>) { super(message); this.status = status; this.code = code; this.extra = extra; }
}
export const bad = (code: string, message: string, extra?: Record<string, unknown>) => new HttpError(400, code, message, extra);

export function str(v: unknown, field: string, min: number, max: number): string {
  if (typeof v !== 'string') throw bad('invalid', `${field} is required`);
  const s = v.trim();
  if (s.length < min || s.length > max) throw bad('invalid', `${field} must be ${min} to ${max} characters`);
  return s;
}
export function obj(v: unknown): Record<string, unknown> {
  if (!v || typeof v !== 'object' || Array.isArray(v)) throw bad('invalid', 'A JSON object is required');
  return v as Record<string, unknown>;
}
export function int(v: unknown, field: string, min: number, max: number): number {
  if (typeof v !== 'number' || !Number.isInteger(v) || v < min || v > max) throw bad('invalid', `${field} must be a whole number from ${min} to ${max}`);
  return v;
}
