// Non-TS runtime assets that tsc does not emit.
import { cpSync, mkdirSync } from 'node:fs';
mkdirSync('dist/graphql', { recursive: true });
mkdirSync('dist/workers', { recursive: true });
cpSync('src/graphql/schema.graphql', 'dist/graphql/schema.graphql');
cpSync('src/workers/heic-worker.mjs', 'dist/workers/heic-worker.mjs');
console.log('assets copied');
