import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';

/** 256-bit random secret handed to the client once; only its hash is stored. */
export function generateToken(): string {
  return randomBytes(32).toString('base64url');
}

/** SHA-256 (not bcrypt): the token is high-entropy, and this runs on every polled request. */
export function hashToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

export function tokensMatch(hashA: string, hashB: string): boolean {
  const a = Buffer.from(hashA, 'hex');
  const b = Buffer.from(hashB, 'hex');
  return a.length === b.length && timingSafeEqual(a, b);
}

const TOKEN_SHAPE = /^[A-Za-z0-9_-]{20,128}$/;
export function isPlausibleToken(token: unknown): token is string {
  return typeof token === 'string' && TOKEN_SHAPE.test(token);
}
