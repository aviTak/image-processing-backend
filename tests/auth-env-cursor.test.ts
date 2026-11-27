import { describe, expect, it } from 'vitest';
import { generateToken, hashToken, isPlausibleToken, tokensMatch } from '../src/auth/token.ts';
import { parseEnv } from '../src/config/env.ts';
import { decodeCursor, encodeCursor } from '../src/services/images.ts';

describe('tokens', () => {
  it('generates unguessable url-safe tokens and stable hashes', () => {
    const a = generateToken();
    const b = generateToken();
    expect(a).not.toBe(b);
    expect(isPlausibleToken(a)).toBe(true);
    expect(hashToken(a)).toBe(hashToken(a));
    expect(hashToken(a)).toMatch(/^[0-9a-f]{64}$/);
  });
  it('compares hashes in constant time and rejects malformed input', () => {
    const h = hashToken('x'.repeat(30));
    expect(tokensMatch(h, h)).toBe(true);
    expect(tokensMatch(h, hashToken('y'.repeat(30)))).toBe(false);
    expect(tokensMatch(h, 'abcd')).toBe(false);
    expect(isPlausibleToken('short')).toBe(false);
    expect(isPlausibleToken("'; DROP TABLE--" + 'x'.repeat(20))).toBe(false);
    expect(isPlausibleToken(undefined)).toBe(false);
  });
});

describe('cursor', () => {
  it('round-trips (createdAt, id)', () => {
    const img = { createdAt: new Date('2026-01-02T03:04:05.678Z'), id: '3b444cbd-164d-4b1d-a685-6ccf0176b8a4' };
    expect(decodeCursor(encodeCursor(img))).toEqual({ c: '2026-01-02T03:04:05.678Z', i: img.id });
  });
  it('rejects garbage', () => {
    expect(() => decodeCursor('not-a-cursor')).toThrow();
    expect(() => decodeCursor(Buffer.from(JSON.stringify({ c: 'nope', i: 'x' })).toString('base64url'))).toThrow();
  });
});

describe('env validation', () => {
  const base = {
    DATABASE_URL: 'postgresql://u:p@h:1/db',
    S3_ENDPOINT: 'https://example.com',
    S3_BUCKET: 'b',
    S3_ACCESS_KEY_ID: 'k',
    S3_SECRET_ACCESS_KEY: 's',
  };
  it('applies defaults', () => {
    const env = parseEnv(base);
    expect(env.MAX_FILE_BYTES).toBe(25 * 1024 * 1024);
    expect(env.MAX_ACCEPTED).toBe(10);
    expect(env.INTROSPECTION).toBe(true);
    expect(env.ROLE).toBe('all');
  });
  it('fails fast with a readable message when required config is missing', () => {
    expect(() => parseEnv({})).toThrow(/DATABASE_URL/);
  });
  it('rejects invalid values', () => {
    expect(() => parseEnv({ ...base, ROLE: 'nope' })).toThrow(/ROLE/);
    expect(() => parseEnv({ ...base, PHASH_MAX_DISTANCE: '99' })).toThrow(/PHASH_MAX_DISTANCE/);
  });
});
