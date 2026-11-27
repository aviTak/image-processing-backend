import type { PhotoSet } from '@prisma/client';
import { generateToken, hashToken } from '../auth/token.ts';
import { env } from '../config/env.ts';
import { prisma } from '../db/prisma.ts';

export async function createPhotoSet(): Promise<{ photoSet: PhotoSet; token: string }> {
  const token = generateToken();
  const photoSet = await prisma.photoSet.create({
    data: {
      tokenHash: hashToken(token),
      minRequired: env.MIN_REQUIRED,
      maxAccepted: env.MAX_ACCEPTED,
      maxAttempts: env.MAX_ATTEMPTS,
      createdAt: new Date(),
    },
  });
  return { photoSet, token };
}

export async function findByToken(token: string): Promise<PhotoSet | null> {
  return prisma.photoSet.findUnique({ where: { tokenHash: hashToken(token) } });
}

export async function photoSetView(ps: PhotoSet) {
  const [acceptedCount, attemptCount] = await Promise.all([
    prisma.image.count({ where: { photoSetId: ps.id, status: 'ACCEPTED', deletedAt: null } }),
    prisma.image.count({ where: { photoSetId: ps.id, deletedAt: null } }),
  ]);
  return {
    id: ps.id,
    minRequired: ps.minRequired,
    maxAccepted: ps.maxAccepted,
    maxAttempts: ps.maxAttempts,
    acceptedCount,
    attemptCount,
    remainingSlots: Math.max(0, ps.maxAttempts - attemptCount),
    canContinue: acceptedCount >= ps.minRequired,
  };
}
