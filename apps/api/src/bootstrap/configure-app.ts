import { RequestMethod } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify';
import { Logger } from 'nestjs-pino';
import type { Env } from '../config/env.schema.js';
import { ProblemDetailsFilter } from '../platform/http/problem-details.filter.js';
import { genReqId, registerRequestIdHeader } from '../platform/http/request-id.js';

export const API_PREFIX = 'api/v1';

export function createFastifyAdapter(): FastifyAdapter {
  return new FastifyAdapter({ trustProxy: true, genReqId, requestIdHeader: false });
}

/** `main.ts` va e2e testlar uchun BIR XIL sozlama — testlar produksiya konfiguratsiyasini tekshiradi. */
export function configureApp(app: NestFastifyApplication): NestFastifyApplication {
  app.useLogger(app.get(Logger));
  registerRequestIdHeader(app.getHttpAdapter().getInstance());
  app.setGlobalPrefix(API_PREFIX, {
    exclude: [
      { path: 'health', method: RequestMethod.GET },
      { path: 'health/live', method: RequestMethod.GET },
      { path: 'health/ping', method: RequestMethod.GET },
    ],
  });
  app.useGlobalFilters(new ProblemDetailsFilter());
  // Frontend TZ 4.1: web panel boshqa domendan ishlasa — faqat ro'yxatdagi originlar
  const origins = app.get<ConfigService<Env, true>>(ConfigService).get('WEB_ORIGINS', {
    infer: true,
  });
  if (origins.length > 0) {
    app.enableCors({
      origin: origins,
      methods: ['GET', 'POST', 'PATCH', 'DELETE'],
      allowedHeaders: ['authorization', 'content-type', 'idempotency-key'],
      exposedHeaders: ['x-request-id', 'retry-after', 'idempotent-replayed'],
      maxAge: 600,
    });
  }
  app.enableShutdownHooks();
  return app;
}
