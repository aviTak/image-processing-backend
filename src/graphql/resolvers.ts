import type { Image, ImageStatus } from '@prisma/client';
import { createPhotoSet, photoSetView } from '../services/photoSets.ts';
import * as images from '../services/images.ts';
import type { FileInputData } from '../services/uploadValidation.ts';
import { presignGet } from '../storage/s3.ts';
import { requirePhotoSet, type Context } from './context.ts';

export const resolvers = {
  Query: {
    photoSet: async (_: unknown, __: unknown, ctx: Context) => photoSetView(requirePhotoSet(ctx)),

    images: async (
      _: unknown,
      args: { status?: ImageStatus | null; first?: number | null; after?: string | null },
      ctx: Context,
    ) => images.listImages(requirePhotoSet(ctx), { status: args.status, first: args.first ?? 20, after: args.after }),

    imagesByIds: async (_: unknown, args: { ids: string[] }, ctx: Context) =>
      images.imagesByIds(requirePhotoSet(ctx), args.ids),
  },

  Mutation: {
    createPhotoSet: async () => {
      const { photoSet, token } = await createPhotoSet();
      return { photoSet: await photoSetView(photoSet), token };
    },

    createUploads: async (_: unknown, args: { files: FileInputData[] }, ctx: Context) =>
      images.createUploads(requirePhotoSet(ctx), args.files),

    completeUpload: async (_: unknown, args: { id: string }, ctx: Context) =>
      images.completeUpload(requirePhotoSet(ctx), args.id),

    retryImage: async (_: unknown, args: { id: string }, ctx: Context) =>
      images.retryImage(requirePhotoSet(ctx), args.id),

    deleteImage: async (_: unknown, args: { id: string }, ctx: Context) =>
      images.deleteImage(requirePhotoSet(ctx), args.id),

    clearPhotoSet: async (_: unknown, __: unknown, ctx: Context) => images.clearPhotoSet(requirePhotoSet(ctx)),
  },

  // Signed URLs are only generated when the client actually selects these fields.
  Image: {
    thumbnailUrl: (img: Image) => (img.thumbnailKey ? presignGet(img.thumbnailKey) : null),
    previewUrl: (img: Image) => (img.processedKey ? presignGet(img.processedKey) : null),
    createdAt: (img: Image) => img.createdAt.toISOString(),
    processedAt: (img: Image) => img.processedAt?.toISOString() ?? null,
  },
};
