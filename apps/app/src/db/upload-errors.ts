/**
 * Upload errors PowerSync should not retry. A Postgres error in SQLSTATE class 22
 * (data exception) or 23 (integrity constraint: unique, check, foreign key, not null),
 * or 42501 (row level security denied), fails the same way every time: retrying it
 * would block every later write behind it. Everything else (network failures, auth
 * and JWT errors, 5xx) may pass later and keeps the transaction retrying.
 */

/** The parts of a Supabase `PostgrestError` (plus the response status) this reads. */
export type UploadError = { code?: string | null; status?: number | null };

export function isPermanentUploadError(error: UploadError): boolean {
  const status = error.status ?? 0;
  // 401: an expired or missing token makes RLS deny too; a fresh token fixes it.
  if (status === 401 || status >= 500) return false;
  const code = error.code ?? '';
  if (!/^[0-9A-Z]{5}$/.test(code)) return false;
  return code.startsWith('22') || code.startsWith('23') || code === '42501';
}
