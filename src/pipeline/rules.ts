import type { RejectionReason } from '@prisma/client';
import { hammingDistance } from './hash.ts';
import type { Face } from './types.ts';

export interface FaceThresholds {
  minHeightRatio: number;
  minPx: number;
  secondaryRatio: number;
}

export interface FaceVerdict {
  reasons: RejectionReason[];
  faceCount: number;
  primary: Face | null;
  heightRatio: number | null;
  /** True when a blur check is meaningful: exactly one face, large enough. */
  blurCheckApplicable: boolean;
}

/**
 * Face rules. "Faces" = significant faces: a second face only counts as another person if it is at
 * least `secondaryRatio` of the biggest face (ignores tiny background faces, posters, reflections).
 */
export function evaluateFaces(faces: Face[], imageHeight: number, t: FaceThresholds): FaceVerdict {
  if (faces.length === 0) {
    return { reasons: ['NO_FACE'], faceCount: 0, primary: null, heightRatio: null, blurCheckApplicable: false };
  }
  const primary = faces.reduce((a, b) => (b.height > a.height ? b : a));
  const significant = faces.filter((f) => f.height >= primary.height * t.secondaryRatio);
  const heightRatio = primary.height / imageHeight;

  if (significant.length > 1) {
    return { reasons: ['MULTIPLE_FACES'], faceCount: significant.length, primary, heightRatio, blurCheckApplicable: false };
  }
  if (heightRatio < t.minHeightRatio || primary.height < t.minPx) {
    return { reasons: ['FACE_TOO_SMALL'], faceCount: 1, primary, heightRatio, blurCheckApplicable: false };
  }
  return { reasons: [], faceCount: 1, primary, heightRatio, blurCheckApplicable: true };
}

export interface HashRef {
  sha256: string | null;
  phash: string | null;
}

/** Exact duplicate (SHA-256 of the normalized image) or near-duplicate (dHash Hamming distance). */
export function isTooSimilar(candidate: HashRef, accepted: HashRef[], maxDistance: number): boolean {
  return accepted.some((ref) => {
    if (candidate.sha256 && ref.sha256 && candidate.sha256 === ref.sha256) return true;
    if (candidate.phash && ref.phash) return hammingDistance(candidate.phash, ref.phash) <= maxDistance;
    return false;
  });
}
