import { IncomingMessage, Server, ServerResponse } from 'node:http';
import { Socket } from 'node:net';
import { createApp } from './create-app';
import { ensureDataSourceInitialized } from './database/data-source';
import {
  issueSessionToken,
  verifySessionToken,
} from './modules/auth/credentials';

jest.mock('./app.module', () => ({ AppModule: class MockAppModule {} }));
jest.mock('./database/data-source', () => ({
  ensureDataSourceInitialized: jest.fn(),
}));
jest.mock('./testing/isolation', () => ({ isIsolatedTest: () => false }));

const originalSecret = process.env.JWT_SECRET;

afterEach(() => {
  if (originalSecret === undefined) delete process.env.JWT_SECRET;
  else process.env.JWT_SECRET = originalSecret;
});

test.each([undefined, '', 'REPLACE_WITH_A_FRESH_RANDOM_SECRET'])(
  'startup rejects missing or unusable JWT configuration before database initialization (%p)',
  async (secret) => {
    if (secret === undefined) delete process.env.JWT_SECRET;
    else process.env.JWT_SECRET = secret;
    await expect(createApp()).rejects.toThrow(/JWT_SECRET/);
    expect(ensureDataSourceInitialized).not.toHaveBeenCalled();
  },
);

test('JWT signing and verification use the configured JWT_SECRET', () => {
  const account = 'e6b7e5bb-47c8-4222-87d8-f0e86c7a093f';
  process.env.JWT_SECRET = 'unit-test-secret-for-signing-and-verification';
  const token = issueSessionToken(account, 1);
  expect(verifySessionToken('Bearer ' + token)).toMatchObject({
    id: account,
    version: 1,
  });
  process.env.JWT_SECRET = 'another-unit-test-secret-for-verification';
  expect(() => verifySessionToken('Bearer ' + token)).toThrow();
});

test('GET /health returns 200 and status ok without authentication or a database query', async () => {
  process.env.JWT_SECRET = 'unit-test-secret-for-health-app-startup';
  const app = await createApp();
  try {
    await app.init();
    jest.mocked(ensureDataSourceInitialized).mockClear();

    const request = new IncomingMessage(new Socket());
    request.method = 'GET';
    request.url = '/health';
    const response = new ServerResponse(request);
    const end = jest.spyOn(response, 'end');

    const server: Server = app.getHttpServer();
    server.emit('request', request, response);

    expect(response.statusCode).toBe(200);
    expect(response.getHeader('Content-Type')).toMatch(/^application\/json/);
    expect(end.mock.calls[0]?.[0]?.toString()).toBe('{"status":"ok"}');
    expect(ensureDataSourceInitialized).not.toHaveBeenCalled();
  } finally {
    await app.close();
  }
});
