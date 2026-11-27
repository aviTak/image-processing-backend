import 'dotenv/config';
import { z } from 'zod';

const bool = z
  .enum(['true', 'false', '1', '0'])
  .transform((v) => v === 'true' || v === '1');

const schema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().positive().default(4000),
  // api: GraphQL only | worker: queue consumers only | all: both in one process
  ROLE: z.enum(['api', 'worker', 'all']).default('all'),
  CORS_ORIGINS: z.string().default('http://localhost:5173'),
  INTROSPECTION: bool.default(true),

  DATABASE_URL: z.string().min(1),

  S3_ENDPOINT: z.string().url(),
  S3_REGION: z.string().default('auto'),
  S3_BUCKET: z.string().min(1),
  S3_ACCESS_KEY_ID: z.string().min(1),
  S3_SECRET_ACCESS_KEY: z.string().min(1),
  UPLOAD_URL_TTL_SECONDS: z.coerce.number().int().positive().default(300),

  // Upload limits
  MAX_FILE_BYTES: z.coerce.number().int().positive().default(25 * 1024 * 1024),
  MIN_FILE_BYTES: z.coerce.number().int().positive().default(10 * 1024),
  MAX_PIXELS: z.coerce.number().int().positive().default(40_000_000),
  // HEIC is decoded by WASM (~55 MB RAM per megapixel), so it gets a lower cap.
  MAX_HEIC_PIXELS: z.coerce.number().int().positive().default(24_000_000),
  MIN_WIDTH: z.coerce.number().int().positive().default(512),
  MIN_HEIGHT: z.coerce.number().int().positive().default(512),

  // PhotoSet limits
  MIN_REQUIRED: z.coerce.number().int().positive().default(6),
  MAX_ACCEPTED: z.coerce.number().int().positive().default(10),
  MAX_ATTEMPTS: z.coerce.number().int().positive().default(20),

  // Validation thresholds
  PHASH_MAX_DISTANCE: z.coerce.number().int().min(0).max(64).default(10),
  FACE_MIN_CONFIDENCE: z.coerce.number().min(0).max(1).default(0.8),
  FACE_MIN_HEIGHT_RATIO: z.coerce.number().min(0).max(1).default(0.12),
  FACE_MIN_PX: z.coerce.number().int().positive().default(80),
  // A second face counts as "another person" only if it is at least this fraction of the biggest face.
  FACE_SECONDARY_RATIO: z.coerce.number().min(0).max(1).default(0.4),
  // Calibrated on fixtures (see README): sharp faces score >= ~390, sigma-1 blur ~160, sigma-1.5 blur ~40.
  BLUR_MIN_VARIANCE: z.coerce.number().positive().default(80),

  // Queue / worker
  // HEIC decoding is serialized separately (single worker thread), so 2 is safe for JPEG/PNG.
  WORKER_CONCURRENCY: z.coerce.number().int().positive().default(2),
  JOB_EXPIRE_SECONDS: z.coerce.number().int().positive().default(300),
  JOB_RETRY_LIMIT: z.coerce.number().int().min(0).default(3),
  RECONCILE_STALE_QUEUED_SECONDS: z.coerce.number().int().positive().default(120),
  PENDING_UPLOAD_TTL_SECONDS: z.coerce.number().int().positive().default(3600),

  RATE_LIMIT_QUERIES_PER_MIN: z.coerce.number().int().positive().default(600),
  RATE_LIMIT_MUTATIONS_PER_MIN: z.coerce.number().int().positive().default(90),
});

export type Env = z.infer<typeof schema>;

export function parseEnv(source: NodeJS.ProcessEnv): Env {
  const result = schema.safeParse(source);
  if (!result.success) {
    const issues = result.error.issues.map((i) => `  - ${i.path.join('.')}: ${i.message}`).join('\n');
    throw new Error(`Invalid environment configuration:\n${issues}`);
  }
  return result.data;
}

export const env: Env = parseEnv(process.env);
