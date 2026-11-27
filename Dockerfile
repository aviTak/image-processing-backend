# Debian (glibc) base on purpose: onnxruntime-node and sharp ship glibc prebuilds; Alpine (musl) breaks them.
FROM node:24-bookworm-slim AS build
# Prisma detects the OpenSSL version at generate time; without openssl it falls back to 1.1.x (wrong for bookworm).
RUN apt-get update \
 && apt-get install -y --no-install-recommends openssl ca-certificates \
 && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY prisma ./prisma
RUN npx prisma generate
COPY tsconfig.json tsconfig.build.json ./
COPY scripts/copy-assets.mjs ./scripts/copy-assets.mjs
COPY src ./src
RUN npm run build
# Keep the prisma CLI (needed for `prisma migrate deploy` in the pre-deploy step); drop only devDependencies.
RUN npm prune --omit=dev

FROM node:24-bookworm-slim
ENV NODE_ENV=production
RUN apt-get update \
 && apt-get install -y --no-install-recommends openssl ca-certificates \
 && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
COPY --from=build /app/prisma ./prisma
COPY package.json ./
# YuNet face-detection model (MIT, OpenCV Zoo), bundled so there is no runtime download.
COPY models ./models
USER node
EXPOSE 4000
CMD ["node", "dist/index.js"]
