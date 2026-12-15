import { describe, expect, it } from '@jest/globals';

import { isPermanentUploadError } from './upload-errors';

/** A fake PostgrestError as returned by supabase-js, with the response status. */
const pg = (code: string, status: number) => ({ message: 'x', details: '', hint: '', code, status });

describe('isPermanentUploadError', () => {
  it('discards integrity and data errors', () => {
    for (const code of ['23505', '23514', '23503', '23502', '22P02', '22001', '22007']) {
      expect(isPermanentUploadError(pg(code, 409))).toBe(true);
    }
  });

  it('discards row level security denials for a signed-in user', () => {
    expect(isPermanentUploadError(pg('42501', 403))).toBe(true);
  });

  it('keeps retrying when the token is missing or expired', () => {
    expect(isPermanentUploadError(pg('42501', 401))).toBe(false);
    expect(isPermanentUploadError(pg('PGRST301', 401))).toBe(false);
    expect(isPermanentUploadError(pg('PGRST303', 401))).toBe(false);
  });

  it('keeps retrying network failures, server errors and anything unknown', () => {
    expect(isPermanentUploadError({ code: '', status: 0 })).toBe(false);
    expect(isPermanentUploadError({})).toBe(false);
    expect(isPermanentUploadError(pg('23505', 503))).toBe(false);
    expect(isPermanentUploadError(pg('57014', 500))).toBe(false);
    expect(isPermanentUploadError(pg('08006', 503))).toBe(false);
    expect(isPermanentUploadError(pg('42P01', 404))).toBe(false);
  });
});
