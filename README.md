# Photo upload & validation: backend

GraphQL API that accepts photos, validates each one asynchronously (format, size/resolution, duplicates,
blur, face size, multiple faces), converts HEIC, and reports `ACCEPTED` / `REJECTED` + reasons per photo.

**Stack:** Node 24 · TypeScript · Apollo Server 4 (Express) · Prisma · PostgreSQL · pg-boss (queue) ·
S3-compatible storage (Railway Bucket) · sharp · YuNet face detector (ONNX Runtime).

**Live demo:** https://photocheck.up.railway.app  
**GraphQL API:** https://photocheck-server.up.railway.app/graphql (health: `/healthz`)

The frontend lives in the sibling repo `image-processing-frontend`.

## How it works

```
Browser ── createUploads(files) ──► API ── Image rows (PENDING_UPLOAD) ──► Postgres
   │  ◄── presigned POST tickets ────┘
   ├─ POST file straight to the bucket (size limit enforced by the bucket itself)
   └─ completeUpload(id) ──► API: HeadObject check, status QUEUED, enqueue job (pg-boss)
                                      │
                         worker (same process, ROLE flag) runs the pipeline
                                      │  ├─ reads original, writes processed + thumbnail ──► Bucket
                                      │  └─ commit under advisory lock ───────────────────► Postgres
                                      │
   Browser polls imagesByIds ◄── Postgres (ACCEPTED / REJECTED + reasons)

   Reconciler (pg-boss cron, every minute): re-enqueue stale QUEUED, purge abandoned
   PENDING_UPLOAD, delete objects/rows of soft-deleted images
```

Files never pass through the API (no multipart GraphQL): the API only hands out short-lived presigned
POST policies, so it scales with metadata traffic, not with image bytes.

### Validation pipeline (cheapest check first, one job per image)

| # | Step | Rejection reason |
|---|---|---|
| 1 | Size from `HeadObject` (no download) | `FILE_TOO_LARGE`, `FILE_TOO_SMALL` |
| 2 | Magic bytes via a 64 KB range GET (extension/MIME never trusted) | `UNSUPPORTED_FORMAT` |
| 2b | Pixel count + resolution from the file header, *before* any decode | `FILE_TOO_LARGE`, `LOW_RESOLUTION` |
| 3 | Decode + EXIF-orient + re-encode (HEIC→JPEG in a worker thread); strips EXIF/GPS and polyglot payloads. Everything after uses this normalized image | `CORRUPT`, `LOW_RESOLUTION` |
| 4 | SHA-256 + 64-bit dHash of the normalized image | |
| 5 | Face detection (YuNet) | `NO_FACE`, `MULTIPLE_FACES`, `FACE_TOO_SMALL` |
| 6 | Blur: Laplacian variance of the **face crop** (only if exactly one usable face) | `BLURRY` |
| 7 | Commit under a per-PhotoSet advisory lock: similarity vs accepted photos + accepted-count cap | `TOO_SIMILAR`, `LIMIT_REACHED` |

Statuses: `PENDING_UPLOAD → QUEUED → PROCESSING → ACCEPTED | REJECTED | FAILED`.
`REJECTED` is a deterministic validation result. `FAILED` is an infrastructure failure after retries
(retryable via `retryImage`). Previews/thumbnails are only ever served from the normalized outputs.

### Key design decisions and trade-offs

- **pg-boss over BullMQ/Kafka.** Runs on the Postgres we already have (no Redis service). An image job
  takes seconds of CPU, so the queue is not the bottleneck. Kafka is an event-streaming tool, not a task queue.
  The `exclusive` queue policy + `singletonKey = imageId` guarantees one queued-or-active job per image, which
  makes re-enqueueing (API, retry, reconciler) idempotent.
- **Face detection is local (YuNet, MIT licence, ~230 KB model).** Free, private (photos never leave the
  service), ~100 ms/image on CPU. Behind a `FaceDetector` interface so a cloud detector can be swapped in.
  Trade-off: we wrote the box decode + NMS ourselves (unit-tested). SCRFD/InsightFace were avoided because their
  pretrained weights are non-commercial.
- **Blur on the face crop, never upscaled.** A sharp background must not hide a blurry face, and upscaling a
  small crop would itself blur it. Laplacian variance is a heuristic (texture inflates it, low light deflates it),
  so the threshold is configurable and calibrated (table below).
- **Similarity = dHash Hamming distance.** At most 10 accepted photos per set are compared, in Node. Stored as a
  hex string (a signed `BIGINT` cannot hold an unsigned 64-bit hash, and Postgres `bit_count` does not take bigint).
  At global scale you would index hashes (multi-index hashing / BK-tree).
- **Concurrency correctness.** Heavy work runs outside any lock; only the short commit transaction takes
  `pg_advisory_xact_lock(hashtext(photoSetId))`. Rule: *first image to finish validation wins*. Tested with real
  concurrent commits (`npm run test:int`).
- **Reliability without an outbox table.** A 1-minute pg-boss cron (reconciler) re-enqueues stale `QUEUED`
  images (crash between DB update and enqueue), purges abandoned `PENDING_UPLOAD` rows, and removes objects of
  soft-deleted images (Railway Buckets have no lifecycle rules). Delivery is at-least-once, so every step is
  idempotent (conditional status transitions; a soft-deleted image can never be resurrected).
- **HEIC runs in a worker thread (Piscina).** Measured (spike): ~0.3 s and ~55 MB RAM per megapixel with
  `heic-convert` (sharp's prebuilt libvips cannot decode HEVC). On the main thread that would freeze the API, so
  it runs in one worker thread (one decode at a time bounds memory) and HEIC has its own pixel cap.
- **Auth.** No accounts. `createPhotoSet` returns a random 256-bit token (only its SHA-256 is stored). Every
  resolver is scoped by the token's PhotoSet, so a foreign id looks exactly like a missing one (no IDOR).
- **No PgBouncer.** Prisma and pg-boss share one direct URL; transaction-mode pooling breaks pg-boss's session
  advisory locks and Prisma migrations. With several API instances, pool Prisma only.

## GraphQL API

```graphql
mutation { createPhotoSet { token photoSet { id minRequired maxAccepted remainingSlots } } }   # header x-photoset-token afterwards
mutation($files:[FileInput!]!) { createUploads(files:$files) { imageId url fields{name value} expiresAt } }
mutation($id:ID!) { completeUpload(id:$id) { id status } }
mutation($id:ID!) { retryImage(id:$id) { id status } }     # FAILED only
mutation($id:ID!) { deleteImage(id:$id) }                  # soft delete, objects removed by the reconciler
mutation { clearPhotoSet }                                  # "start over": soft-deletes every image of the set, frees all slots
query { photoSet { acceptedCount attemptCount remainingSlots canContinue } }
query($status:ImageStatus,$first:Int,$after:String) { images(status:$status, first:$first, after:$after) { items { id status rejectionReasons thumbnailUrl previewUrl } nextCursor hasMore } }
query($ids:[ID!]!) { imagesByIds(ids:$ids) { id status rejectionReasons } }
```

`createUploads` is all-or-nothing: if the batch exceeds the remaining slots it fails with
`UPLOAD_SLOTS_EXCEEDED` (`extensions.remaining`). Error codes: `UNAUTHENTICATED`, `NOT_FOUND`,
`BAD_USER_INPUT`, `UPLOAD_SLOTS_EXCEEDED`, `UPLOAD_NOT_FOUND`, `CONFLICT`. Pagination is keyset on
`(createdAt DESC, id DESC)`.

**Testing with Altair:** run the mutations above, set the header `x-photoset-token`. To upload the bytes,
send a multipart POST to the returned `url` with every returned field first and the file last, e.g.
`curl -F key=... -F ... -F file=@photo.jpg <url>` (Altair cannot do the storage POST).

## Security

Magic-byte format checks · server-generated storage keys (UUIDs, never user filenames) · private bucket, short-lived
presigned URLs (POST policy enforces `content-length-range`) · sharp re-encode strips EXIF/polyglots ·
header-based pixel limit before decoding + `limitInputPixels` · IDOR-safe token scoping · helmet, CORS allowlist ·
rate limits (tight on mutations, generous for polling) · GraphQL depth limit, batching off, introspection env-gated,
internal errors masked · zod-validated env (fails fast) · secrets only in env vars.

## Run locally

```bash
cp .env.example .env        # fill DATABASE_URL and S3_* (Railway Postgres + Bucket work from your laptop)
npm install
npx prisma migrate deploy
npm run cors                # one-time: allow the frontend origin on the bucket (CORS_ORIGINS in .env)
npm run dev                 # http://localhost:4000/graphql , health: /healthz
```

## Tests

```bash
npm run typecheck
npm test                    # 42 unit tests (hashing, blur, YuNet decode/NMS, rules, validation, cursor, uuid, env)
npm run test:int            # concurrency + reconciler against the real DB (stop `npm run dev` first)
npm run fixtures            # one-off: downloads public-domain portraits (Wikimedia) and generates QA images
npm run e2e                 # needs `npm run dev`; 32 end-to-end checks through the real API + bucket
npm run drill               # needs `npm run dev`; retries -> dead-letter -> FAILED -> retry -> delete -> cleanup
```

### Blur calibration (face-crop Laplacian variance, `BLUR_MIN_VARIANCE=80`)

| Image | Score |
|---|---|
| Sharp portraits | 393 to 1863 |
| Same portrait, Gaussian blur σ=1 | 163 (accepted) |
| σ=1.5 | 40 (rejected) |
| Face-only blur on a sharp background | 34 (rejected) |
| Whole-image blur σ=10 | 4 (rejected) |

## Configuration

All limits are env vars (see `.env.example`): file size (default 25 MB; the reference UI says 120 MB, kept lower
because HEIC decode memory), pixel caps, min resolution, min/max accepted (6/10, taken from the reference UI),
attempts cap (20), similarity distance, face size ratios, blur threshold, worker concurrency, retry/expiry.

## Deploy on Railway (4 services: api, web, postgres, bucket)

1. **Postgres + Bucket:** add both to the project (use the direct Postgres URL, no PgBouncer).
2. **api service:** deploy this repo (the `Dockerfile` and `railway.json` are used; pre-deploy runs
   `prisma migrate deploy`, health check `/healthz`). Variables:
   `DATABASE_URL=${{Postgres.DATABASE_URL}}`, `S3_ENDPOINT`, `S3_REGION`, `S3_BUCKET`, `S3_ACCESS_KEY_ID`,
   `S3_SECRET_ACCESS_KEY` (from the Bucket's credentials), `CORS_ORIGINS=https://<web-domain>`, `INTROSPECTION=false`
   (or `true` while testing with Altair), `NODE_ENV=production`.
3. **web service:** deploy `image-processing-frontend` with the build-time variable
   `VITE_API_URL=https://<api-domain>/graphql` (set it *before* the build).
4. **Bucket CORS:** run `npm run cors` once with `CORS_ORIGINS=https://<web-domain>,http://localhost:5173`
   and the production bucket credentials (browsers POST directly to the bucket).
5. **Port:** Railway injects `PORT` (8080 here). The domain's target port in Settings → Networking must match it, otherwise the edge answers 502 "Application failed to respond" even though the service is healthy.
6. Watch memory: concurrency defaults to 2 and HEIC decode is single-threaded; raise only with RAM headroom.

## Scaling notes (what I would do next)

Split `ROLE=api` and `ROLE=worker` into separate services (already supported by the env flag) · GraphQL
subscriptions instead of polling · global duplicate detection with an indexed hash search · cropping/auto-fix
suggestions for "face too far" · virus scanning · CDN in front of thumbnails.

## Known limitations

- Face detection model is fixed at 640×640 input, so very small faces in very large images can come back as
  `NO_FACE` instead of `FACE_TOO_SMALL`.
- Laplacian-variance blur is heuristic; thresholds are tuned on studio-style portraits, so real phone selfies
  may need a lower value (`BLUR_MIN_VARIANCE`).
- HEIC memory scales with pixels (24 MP cap by default), which may not cover 48 MP iPhone HEICs.
