import { RequestMethod } from '@nestjs/common';
import {
  HEADERS_METADATA,
  INTERCEPTORS_METADATA,
  METHOD_METADATA,
  PATH_METADATA,
} from '@nestjs/common/constants';
import { TaskController } from './task.controller';

jest.mock('../../database/data-source', () => ({
  ensureDataSourceInitialized: jest.fn(() => {
    throw new Error('Unexpected database connection');
  }),
}));

it('retires standalone comment routes and keeps progress and evidence routes', () => {
  const routes = Object.values(
    Object.getOwnPropertyDescriptors(TaskController.prototype),
  )
    .map(({ value: handler }) => ({
      path: Reflect.getMetadata(PATH_METADATA, handler) as string | undefined,
      method: Reflect.getMetadata(METHOD_METADATA, handler) as
        | RequestMethod
        | undefined,
    }))
    .filter(({ method }) => method !== undefined);

  expect(routes.some(({ path }) => path === ':taskId/comments')).toBe(false);
  expect(routes).toEqual(
    expect.arrayContaining([
      { path: ':taskId/progress', method: RequestMethod.POST },
      { path: ':taskId/updates', method: RequestMethod.GET },
      { path: ':taskId/updates/:updateId/photo', method: RequestMethod.GET },
      { path: ':taskId/assignment-history', method: RequestMethod.GET },
      { path: 'hierarchy/updates', method: RequestMethod.POST },
      { path: 'hierarchy/items/:itemId/photo', method: RequestMethod.GET },
      { path: 'hierarchy/events/:eventId/photo', method: RequestMethod.GET },
    ]),
  );
});

it('uses the bounded task photo interceptor and private headers for Supervisor update photos', () => {
  const { progress, hierarchyUpdate, hierarchyEventPhoto } =
    TaskController.prototype;
  const upload = Reflect.getMetadata(INTERCEPTORS_METADATA, hierarchyUpdate);
  expect(upload).toHaveLength(1);
  expect(upload).toEqual(Reflect.getMetadata(INTERCEPTORS_METADATA, progress));
  expect(Reflect.getMetadata(HEADERS_METADATA, hierarchyEventPhoto)).toEqual(
    expect.arrayContaining([
      { name: 'Cache-Control', value: 'private, no-store' },
      { name: 'X-Content-Type-Options', value: 'nosniff' },
    ]),
  );
});
