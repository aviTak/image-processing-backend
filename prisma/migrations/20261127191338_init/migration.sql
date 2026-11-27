-- CreateEnum
CREATE TYPE "ImageStatus" AS ENUM ('PENDING_UPLOAD', 'QUEUED', 'PROCESSING', 'ACCEPTED', 'REJECTED', 'FAILED');

-- CreateEnum
CREATE TYPE "RejectionReason" AS ENUM ('UNSUPPORTED_FORMAT', 'FILE_TOO_LARGE', 'FILE_TOO_SMALL', 'LOW_RESOLUTION', 'CORRUPT', 'TOO_SIMILAR', 'NO_FACE', 'MULTIPLE_FACES', 'FACE_TOO_SMALL', 'BLURRY', 'LIMIT_REACHED');

-- CreateTable
CREATE TABLE "PhotoSet" (
    "id" UUID NOT NULL,
    "tokenHash" TEXT NOT NULL,
    "minRequired" INTEGER NOT NULL,
    "maxAccepted" INTEGER NOT NULL,
    "maxAttempts" INTEGER NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PhotoSet_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Image" (
    "id" UUID NOT NULL,
    "photoSetId" UUID NOT NULL,
    "originalName" TEXT NOT NULL,
    "declaredMime" TEXT NOT NULL,
    "detectedMime" TEXT,
    "sizeBytes" INTEGER,
    "width" INTEGER,
    "height" INTEGER,
    "originalKey" TEXT NOT NULL,
    "processedKey" TEXT,
    "thumbnailKey" TEXT,
    "sha256" TEXT,
    "phash" TEXT,
    "blurScore" DOUBLE PRECISION,
    "faceCount" INTEGER,
    "faceHeightRatio" DOUBLE PRECISION,
    "status" "ImageStatus" NOT NULL DEFAULT 'PENDING_UPLOAD',
    "rejectionReasons" "RejectionReason"[],
    "failureMessage" TEXT,
    "attemptCount" INTEGER NOT NULL DEFAULT 0,
    "deletedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "processedAt" TIMESTAMP(3),

    CONSTRAINT "Image_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "PhotoSet_tokenHash_key" ON "PhotoSet"("tokenHash");

-- CreateIndex
CREATE INDEX "Image_photoSetId_status_createdAt_id_idx" ON "Image"("photoSetId", "status", "createdAt", "id");

-- CreateIndex
CREATE INDEX "Image_photoSetId_sha256_idx" ON "Image"("photoSetId", "sha256");

-- CreateIndex
CREATE INDEX "Image_status_updatedAt_idx" ON "Image"("status", "updatedAt");

-- CreateIndex
CREATE INDEX "Image_deletedAt_idx" ON "Image"("deletedAt");

-- AddForeignKey
ALTER TABLE "Image" ADD CONSTRAINT "Image_photoSetId_fkey" FOREIGN KEY ("photoSetId") REFERENCES "PhotoSet"("id") ON DELETE CASCADE ON UPDATE CASCADE;
