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
