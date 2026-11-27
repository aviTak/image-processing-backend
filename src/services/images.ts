import { randomUUID } from 'node:crypto';
import type { Image, ImageStatus, PhotoSet, Prisma } from '@prisma/client';
import { env } from '../config/env.ts';
import { prisma } from '../db/prisma.ts';
import { userError } from '../graphql/errors.ts';
import { enqueueImage } from '../queue/boss.ts';
import { deleteObject, headObject, keys, presignUpload } from '../storage/s3.ts';
import { checkFileInput, type FileInputData } from './uploadValidation.ts';

export interface UploadTicket {
  imageId: string;
  url: string;
  fields: { name: string; value: string }[];
  expiresAt: string;
}

const MAX_BATCH = 50;

/**
 * Reserves upload slots and returns presigned POST tickets. All-or-nothing: if the batch does not fit
 * in the remaining attempt slots the whole mutation fails, so the client never has a half-accepted batch.
 * The count + insert happen under the per-PhotoSet advisory lock, so concurrent batches cannot overshoot.
 */
export async function createUploads(photoSet: PhotoSet, files: FileInputData[]): Promise<UploadTicket[]> {
  if (files.length === 0) throw userError('BAD_USER_INPUT', 'No files supplied');
  if (files.length > MAX_BATCH) throw userError('BAD_USER_INPUT', `At most ${MAX_BATCH} files per request`);

  const checked = files.map((f) => {
    const res = checkFileInput(f, env.MAX_FILE_BYTES);
    if (!res.ok) throw userError('BAD_USER_INPUT', res.message);
    return { file: f, cleanName: res.cleanName };
  });

  const rows = await prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${photoSet.id}))`;
    const used = await tx.image.count({ where: { photoSetId: photoSet.id, deletedAt: null } });
    const remaining = Math.max(0, photoSet.maxAttempts - used);
    if (checked.length > remaining) {
      throw userError('UPLOAD_SLOTS_EXCEEDED', `Only ${remaining} upload slot${remaining === 1 ? '' : 's'} remaining`, {
        remaining,
      });
    }
    const now = Date.now();
    const data = checked.map(({ file, cleanName }, index) => {
      const id = randomUUID();
      return {
        id,
        photoSetId: photoSet.id,
        originalName: cleanName,
        declaredMime: file.mimeType.toLowerCase(),
        sizeBytes: file.sizeBytes,
        originalKey: keys.original(photoSet.id, id),
        // +index ms keeps upload order stable within a batch (cursor ordering is createdAt, id).
        createdAt: new Date(now + index),
      } satisfies Prisma.ImageCreateManyInput;
    });
    await tx.image.createMany({ data });
    return data;
  });

  return Promise.all(
    rows.map(async (row) => {
      const ticket = await presignUpload(row.originalKey, env.MAX_FILE_BYTES);
      return {
        imageId: row.id,
        url: ticket.url,
        fields: Object.entries(ticket.fields).map(([name, value]) => ({ name, value })),
        expiresAt: ticket.expiresAt.toISOString(),
      };
    }),
  );
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** Ids are @db.Uuid columns: a malformed string must never reach Prisma (it would surface as a 500). */
export const isUuid = (value: string): boolean => UUID_RE.test(value);

async function findOwned(photoSet: PhotoSet, id: string): Promise<Image> {
  if (!isUuid(id)) throw userError('NOT_FOUND', 'Image not found');
  // Always scoped by BOTH id and the authenticated PhotoSet: a foreign id looks exactly like a missing one.
  const image = await prisma.image.findFirst({ where: { id, photoSetId: photoSet.id, deletedAt: null } });
  if (!image) throw userError('NOT_FOUND', 'Image not found');
  return image;
}

export async function completeUpload(photoSet: PhotoSet, id: string): Promise<Image> {
  const image = await findOwned(photoSet, id);
  if (image.status !== 'PENDING_UPLOAD') return image; // idempotent

  const head = await headObject(image.originalKey);
  if (!head) throw userError('UPLOAD_NOT_FOUND', 'The file has not been uploaded yet');

  // Backstop for storage-level limits: reject immediately and drop the object.
  if (head.size > env.MAX_FILE_BYTES || head.size < env.MIN_FILE_BYTES) {
    const reason = head.size > env.MAX_FILE_BYTES ? 'FILE_TOO_LARGE' : 'FILE_TOO_SMALL';
    await prisma.image.updateMany({
      where: { id, status: 'PENDING_UPLOAD' },
      data: { status: 'REJECTED', rejectionReasons: [reason], sizeBytes: head.size, processedAt: new Date() },
    });
    if (head.size > env.MAX_FILE_BYTES) await deleteObject(image.originalKey);
    return prisma.image.findUniqueOrThrow({ where: { id } });
  }

  const moved = await prisma.image.updateMany({
    where: { id, status: 'PENDING_UPLOAD' },
    data: { status: 'QUEUED', sizeBytes: head.size },
  });
  // If sending fails after the status change, the reconciler re-enqueues stale QUEUED rows.
  if (moved.count === 1) await enqueueImage(id);
  return prisma.image.findUniqueOrThrow({ where: { id } });
}

export async function retryImage(photoSet: PhotoSet, id: string): Promise<Image> {
  await findOwned(photoSet, id);
  const moved = await prisma.image.updateMany({
    where: { id, status: 'FAILED', deletedAt: null },
    data: { status: 'QUEUED', failureMessage: null },
  });
  if (moved.count === 0) throw userError('CONFLICT', 'Only failed images can be retried');
  await enqueueImage(id);
  return prisma.image.findUniqueOrThrow({ where: { id } });
}

/** Soft delete. A worker finishing later cannot resurrect it (its commit requires deletedAt IS NULL); the reconciler removes the objects. */
export async function deleteImage(photoSet: PhotoSet, id: string): Promise<boolean> {
  await findOwned(photoSet, id);
  await prisma.image.updateMany({ where: { id, deletedAt: null }, data: { deletedAt: new Date() } });
  return true;
}

/** "Start over". Same soft-delete path as deleteImage: in-flight workers cannot resurrect rows, the reconciler removes the objects. */
export async function clearPhotoSet(photoSet: PhotoSet): Promise<number> {
  const res = await prisma.image.updateMany({ where: { photoSetId: photoSet.id, deletedAt: null }, data: { deletedAt: new Date() } });
  return res.count;
}

// ---- queries ----

interface Cursor {
  c: string;
  i: string;
}

export function encodeCursor(image: Pick<Image, 'createdAt' | 'id'>): string {
  return Buffer.from(JSON.stringify({ c: image.createdAt.toISOString(), i: image.id } satisfies Cursor)).toString('base64url');
}

export function decodeCursor(raw: string): Cursor {
  try {
    const parsed = JSON.parse(Buffer.from(raw, 'base64url').toString('utf8')) as Cursor;
    if (typeof parsed.c !== 'string' || typeof parsed.i !== 'string' || Number.isNaN(Date.parse(parsed.c)) || !isUuid(parsed.i)) {
      throw new Error();
    }
    return parsed;
  } catch {
    throw userError('BAD_USER_INPUT', 'Invalid cursor');
  }
}

export async function listImages(photoSet: PhotoSet, opts: { status?: ImageStatus | null; first: number; after?: string | null }) {
  const first = Math.min(Math.max(opts.first, 1), 100);
  const where: Prisma.ImageWhereInput = { photoSetId: photoSet.id, deletedAt: null };
  if (opts.status) where.status = opts.status;
  if (opts.after) {
    const cur = decodeCursor(opts.after);
    const createdAt = new Date(cur.c);
    // Stable keyset pagination on (createdAt DESC, id DESC).
    where.OR = [{ createdAt: { lt: createdAt } }, { createdAt, id: { lt: cur.i } }];
  }
  const rows = await prisma.image.findMany({
    where,
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    take: first + 1,
  });
  const items = rows.slice(0, first);
  const hasMore = rows.length > first;
  return { items, hasMore, nextCursor: hasMore && items.length > 0 ? encodeCursor(items[items.length - 1]!) : null };
}

export async function imagesByIds(photoSet: PhotoSet, ids: string[]): Promise<Image[]> {
  const unique = [...new Set(ids)].slice(0, 100).filter(isUuid);
  if (unique.length === 0) return [];
  return prisma.image.findMany({
    where: { id: { in: unique }, photoSetId: photoSet.id, deletedAt: null },
    orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
  });
}
