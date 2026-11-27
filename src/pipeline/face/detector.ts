import type { Face } from '../types.ts';

/**
 * Swappable face-detection boundary. The default implementation is local (YuNet via ONNX Runtime);
 * a cloud detector (e.g. AWS Rekognition) could implement the same interface.
 * Input is an already-normalized (oriented, EXIF-stripped) image; boxes are in that image's pixels.
 */
export interface FaceDetector {
  detect(image: Buffer): Promise<{ faces: Face[]; imageWidth: number; imageHeight: number }>;
}
