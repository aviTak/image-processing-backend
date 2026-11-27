import type { IncomingMessage } from 'node:http';
import type { PhotoSet } from '@prisma/client';
import { isPlausibleToken } from '../auth/token.ts';
import { findByToken } from '../services/photoSets.ts';
import { userError } from './errors.ts';

export interface Context {
  /** The PhotoSet that owns the x-photoset-token header, or null when absent/unknown. */
  photoSet: PhotoSet | null;
}

export async function buildContext(req: IncomingMessage): Promise<Context> {
  const header = req.headers['x-photoset-token'];
  const token = Array.isArray(header) ? header[0] : header;
  if (!isPlausibleToken(token)) return { photoSet: null };
  return { photoSet: await findByToken(token) };
}

/** Every resolver except createPhotoSet goes through this, so ownership scoping cannot be forgotten. */
export function requirePhotoSet(ctx: Context): PhotoSet {
  if (!ctx.photoSet) throw userError('UNAUTHENTICATED', 'Missing or invalid x-photoset-token');
  return ctx.photoSet;
}
