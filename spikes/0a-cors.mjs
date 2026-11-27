import 'dotenv/config';
import { S3Client, GetBucketCorsCommand } from '@aws-sdk/client-s3';
const { S3_ENDPOINT, S3_REGION, S3_BUCKET, S3_ACCESS_KEY_ID, S3_SECRET_ACCESS_KEY } = process.env;
const s3 = new S3Client({ endpoint: S3_ENDPOINT, region: S3_REGION, credentials: { accessKeyId: S3_ACCESS_KEY_ID, secretAccessKey: S3_SECRET_ACCESS_KEY } });
try { const c = await s3.send(new GetBucketCorsCommand({ Bucket: S3_BUCKET })); console.log('GetBucketCors:', JSON.stringify(c.CORSRules)); }
catch (e) { console.log('GetBucketCors failed:', e.name); }
const host = new URL(S3_ENDPOINT).host;
for (const url of [`https://${S3_BUCKET}.${host}/spike/x.jpg`, `https://${host}/${S3_BUCKET}/spike/x.jpg`]) {
  for (const method of ['PUT', 'POST']) {
    const res = await fetch(url, { method: 'OPTIONS', headers: { Origin: 'http://localhost:5173', 'Access-Control-Request-Method': method, 'Access-Control-Request-Headers': 'content-type' } });
    console.log(method, url.slice(0, 60), '->', res.status, 'allow-origin=', res.headers.get('access-control-allow-origin'), 'methods=', res.headers.get('access-control-allow-methods'));
  }
}
