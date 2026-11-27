import {
  S3Client,
  GetObjectCommand,
  HeadObjectCommand,
  PutObjectCommand,
  DeleteObjectCommand,
  type S3ClientConfig,
} from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { createPresignedPost } from '@aws-sdk/s3-presigned-post';
import { env } from '../config/env.ts';

const config: S3ClientConfig = {
  endpoint: env.S3_ENDPOINT,
  region: env.S3_REGION,
  credentials: { accessKeyId: env.S3_ACCESS_KEY_ID, secretAccessKey: env.S3_SECRET_ACCESS_KEY },
};

export const s3 = new S3Client(config);
const Bucket = env.S3_BUCKET;

/** Keys are always server-generated from UUIDs; user filenames never reach the object key. */
export const keys = {
  original: (photoSetId: string, imageId: string) => `photosets/${photoSetId}/${imageId}/original`,
  processed: (photoSetId: string, imageId: string, ext: 'jpg' | 'png') =>
    `photosets/${photoSetId}/${imageId}/processed.${ext}`,
  thumbnail: (photoSetId: string, imageId: string) => `photosets/${photoSetId}/${imageId}/thumb.jpg`,
};

export interface UploadTicketData {
  url: string;
  fields: Record<string, string>;
  expiresAt: Date;
}

/**
 * Presigned POST: the bucket itself rejects bodies outside content-length-range
 * (verified against Railway Bucket in spike 0a), so oversized uploads never land.
 */
export async function presignUpload(key: string, maxBytes: number): Promise<UploadTicketData> {
  const expires = env.UPLOAD_URL_TTL_SECONDS;
  const post = await createPresignedPost(s3, {
    Bucket,
    Key: key,
    Expires: expires,
    Conditions: [['content-length-range', 1, maxBytes]],
  });
  return { url: post.url, fields: post.fields, expiresAt: new Date(Date.now() + expires * 1000) };
}

export async function headObject(key: string): Promise<{ size: number } | null> {
  try {
    const res = await s3.send(new HeadObjectCommand({ Bucket, Key: key }));
    return { size: res.ContentLength ?? 0 };
  } catch (err) {
    if (isNotFound(err)) return null;
    throw err;
  }
}

/** Fetch only the first bytes of an object (used for magic-byte sniffing). */
export async function getRange(key: string, start: number, end: number): Promise<Buffer> {
  const res = await s3.send(new GetObjectCommand({ Bucket, Key: key, Range: `bytes=${start}-${end}` }));
  return Buffer.from(await res.Body!.transformToByteArray());
}

export async function getObject(key: string): Promise<Buffer> {
  const res = await s3.send(new GetObjectCommand({ Bucket, Key: key }));
  return Buffer.from(await res.Body!.transformToByteArray());
}

export async function putObject(key: string, body: Buffer, contentType: string): Promise<void> {
  await s3.send(new PutObjectCommand({ Bucket, Key: key, Body: body, ContentType: contentType }));
}

export async function deleteObject(key: string): Promise<void> {
  await s3.send(new DeleteObjectCommand({ Bucket, Key: key }));
}

const HOUR_MS = 3_600_000;

/**
 * Presigned GET with a stable URL for an hour: the signing date is rounded down to the hour,
 * so polling returns identical URLs (no <img> reload flicker) while links still expire.
 */
export async function presignGet(key: string): Promise<string> {
  const signingDate = new Date(Math.floor(Date.now() / HOUR_MS) * HOUR_MS);
  return getSignedUrl(s3, new GetObjectCommand({ Bucket, Key: key }), {
    expiresIn: 2 * 3600,
    signingDate,
  });
}

function isNotFound(err: unknown): boolean {
  const e = err as { name?: string; $metadata?: { httpStatusCode?: number } };
  return e?.name === 'NotFound' || e?.name === 'NoSuchKey' || e?.$metadata?.httpStatusCode === 404;
}
