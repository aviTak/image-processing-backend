import type { RejectionReason } from '@prisma/client';

export type DetectedFormat = 'jpeg' | 'png' | 'heic';

export interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface Face extends Box {
  score: number;
}

/** Thrown inside the pipeline for deterministic validation failures (never retried). */
export class RejectionError extends Error {
  constructor(
    public readonly reasons: RejectionReason[],
    message?: string,
  ) {
    super(message ?? reasons.join(','));
    this.name = 'RejectionError';
  }
}
