// Applies the bucket CORS rule so browsers can POST directly to the presigned URL.
// Run after (re)deploying the frontend: CORS_ORIGINS=https://my-web.up.railway.app,http://localhost:5173 npm run cors
import { GetBucketCorsCommand, PutBucketCorsCommand } from '@aws-sdk/client-s3';
import { env } from '../src/config/env.ts';
import { s3 } from '../src/storage/s3.ts';

const origins = env.CORS_ORIGINS.split(',').map((o) => o.trim()).filter(Boolean);
await s3.send(
  new PutBucketCorsCommand({
    Bucket: env.S3_BUCKET,
    CORSConfiguration: {
      CORSRules: [
        {
          AllowedOrigins: origins,
          AllowedMethods: ['GET', 'POST', 'PUT', 'HEAD'],
          AllowedHeaders: ['*'],
          ExposeHeaders: ['ETag'],
          MaxAgeSeconds: 3000,
        },
      ],
    },
  }),
);
const current = await s3.send(new GetBucketCorsCommand({ Bucket: env.S3_BUCKET }));
console.log('Bucket CORS now:', JSON.stringify(current.CORSRules));
