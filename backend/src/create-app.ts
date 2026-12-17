import { requireJwtSecret } from './modules/auth/session-config';
import { INestApplication } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { json, urlencoded, type Request, type Response } from 'express';
import { AppModule } from './app.module';
import { isIsolatedTest, assertIsolatedTest } from './testing/isolation';
import { baselineHttpMiddleware } from './testing/metrics';
import { ensureDataSourceInitialized } from './database/data-source';

export async function createApp(): Promise<INestApplication> {
  requireJwtSecret();
  await ensureDataSourceInitialized();

  const app = await NestFactory.create(AppModule);
  if (isIsolatedTest()) {
    assertIsolatedTest();
    app.use(baselineHttpMiddleware);
  }
  app.use(
    json({
      limit: process.env.REQUEST_BODY_LIMIT || '1mb',
      verify: (req, _res, buffer) => {
        if (
          req.url?.split('?')[0].replace(/\/$/, '') === '/api/whatsapp/webhook'
        ) {
          Object.assign(req, { rawBody: Buffer.from(buffer) });
        }
      },
    }),
  );
  app.use(
    urlencoded({
      extended: true,
      limit: process.env.REQUEST_BODY_LIMIT || '1mb',
    }),
  );

  const defaultCorsOrigins = ['http://localhost:3010', 'http://127.0.0.1:3010'];
  const corsOrigins = [
    ...new Set([
      ...defaultCorsOrigins,
      ...(process.env.CORS_ORIGINS || '')
        .split(',')
        .map((value) => value.trim())
        .filter(Boolean),
    ]),
  ];

  const isPrivateNetworkFrontend = (origin: string) => {
    try {
      const url = new URL(origin);
      const { hostname, port, protocol } = url;

      return (
        protocol === 'http:' &&
        port === '3010' &&
        (hostname === 'localhost' ||
          hostname === '127.0.0.1' ||
          /^10\./.test(hostname) ||
          /^192\.168\./.test(hostname) ||
          /^172\.(1[6-9]|2\d|3[0-1])\./.test(hostname))
      );
    } catch {
      return false;
    }
  };

  const isVercelPreview = (origin: string) => {
    if (process.env.ALLOW_VERCEL_PREVIEWS !== 'true') {
      return false;
    }

    try {
      return new URL(origin).hostname.endsWith('.vercel.app');
    } catch {
      return false;
    }
  };

  app.enableCors({
    origin: (origin, callback) => {
      if (
        !origin ||
        corsOrigins.includes(origin) ||
        isPrivateNetworkFrontend(origin) ||
        isVercelPreview(origin)
      ) {
        callback(null, true);
        return;
      }

      callback(new Error(`CORS origin not allowed: ${origin}`));
    },
    credentials: true,
  });
  app
    .getHttpAdapter()
    .get('/health', (_request: Request, response: Response) => {
      response.status(200).json({ status: 'ok' });
    });
  app.setGlobalPrefix('api');

  return app;
}
