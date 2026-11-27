import { readFileSync } from 'node:fs';
import http from 'node:http';
import { ApolloServer } from '@apollo/server';
import { expressMiddleware } from '@apollo/server/express4';
import { ApolloServerPluginDrainHttpServer } from '@apollo/server/plugin/drainHttpServer';
import cors from 'cors';
import express from 'express';
import { rateLimit } from 'express-rate-limit';
import helmet from 'helmet';
import depthLimit from 'graphql-depth-limit';
import { env } from './config/env.ts';
import { prisma } from './db/prisma.ts';
import { buildContext, type Context } from './graphql/context.ts';
import { resolvers } from './graphql/resolvers.ts';
import { errorFields, log } from './lib/logger.ts';

const typeDefs = readFileSync(new URL('./graphql/schema.graphql', import.meta.url), 'utf8');

// Error codes that are safe (and useful) to show to clients; anything else is masked.
const PUBLIC_CODES = new Set([
  'UNAUTHENTICATED',
  'NOT_FOUND',
  'BAD_USER_INPUT',
  'UPLOAD_SLOTS_EXCEEDED',
  'UPLOAD_NOT_FOUND',
  'CONFLICT',
  'GRAPHQL_VALIDATION_FAILED',
  'GRAPHQL_PARSE_FAILED',
  'PERSISTED_QUERY_NOT_FOUND',
  'OPERATION_RESOLUTION_FAILURE',
]);

export async function createApp() {
  const app = express();
  const httpServer = http.createServer(app);

  app.disable('x-powered-by');
  app.set('trust proxy', 1); // Railway terminates TLS in front of the service
  app.use(helmet());

  const allowedOrigins = env.CORS_ORIGINS.split(',').map((o) => o.trim()).filter(Boolean);
  app.use(
    cors({
      origin: (origin, cb) => cb(null, !origin || allowedOrigins.includes(origin)),
      allowedHeaders: ['content-type', 'x-photoset-token'],
      methods: ['POST', 'GET', 'OPTIONS'],
      maxAge: 600,
    }),
  );

  app.get('/healthz', async (_req, res) => {
    try {
      await prisma.$queryRaw`SELECT 1`;
      res.json({ ok: true });
    } catch {
      res.status(503).json({ ok: false });
    }
  });

  const server = new ApolloServer<Context>({
    typeDefs,
    resolvers,
    introspection: env.INTROSPECTION,
    validationRules: [depthLimit(8)],
    includeStacktraceInErrorResponses: false,
    plugins: [ApolloServerPluginDrainHttpServer({ httpServer })],
    formatError: (formatted, error) => {
      const code = formatted.extensions?.code as string | undefined;
      if (code && PUBLIC_CODES.has(code)) return formatted;
      log.error('unhandled resolver error', errorFields(error));
      return { message: 'Internal server error', extensions: { code: 'INTERNAL_SERVER_ERROR' } };
    },
  });
  await server.start();

  // Polling queries are frequent and cheap; mutations are the abuse surface, so they get a tighter limit.
  const isMutation = (body: unknown) => typeof (body as { query?: unknown })?.query === 'string' && /\bmutation\b/.test((body as { query: string }).query);
  const mutationLimiter = rateLimit({ windowMs: 60_000, limit: env.RATE_LIMIT_MUTATIONS_PER_MIN, standardHeaders: 'draft-7', legacyHeaders: false });
  const queryLimiter = rateLimit({ windowMs: 60_000, limit: env.RATE_LIMIT_QUERIES_PER_MIN, standardHeaders: 'draft-7', legacyHeaders: false });

  app.use(
    '/graphql',
    express.json({ limit: '100kb' }),
    (req, res, next) => (isMutation(req.body) ? mutationLimiter(req, res, next) : queryLimiter(req, res, next)),
    expressMiddleware(server, { context: async ({ req }) => buildContext(req) }),
  );

  return { app, httpServer, server };
}
