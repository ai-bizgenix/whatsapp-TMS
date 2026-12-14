import { BadRequestException, ForbiddenException } from '@nestjs/common';
import { GoogleDriveController } from './google-drive.controller';
import type { GoogleDriveService } from './google-drive.service';

jest.mock('../../database/data-source', () => ({
  ensureDataSourceInitialized: jest.fn(),
}));

const cookieName = '__Secure-tms-google-drive-oauth';
const cookieOptions = {
  httpOnly: true,
  sameSite: 'lax',
  secure: true,
  path: '/api/google-drive/callback',
};

function fixture() {
  const start = jest.fn();
  const complete = jest.fn();
  const controller = new GoogleDriveController({
    start,
    complete,
  } as unknown as GoogleDriveService);
  const response = { cookie: jest.fn(), clearCookie: jest.fn() };
  return { controller, start, complete, response };
}

describe('GoogleDriveController', () => {
  it('binds the initiating browser without disclosing the nonce in the response', async () => {
    const { controller, start, response } = fixture();
    const authorizationUrl = 'https://accounts.google.com/o/oauth2/v2/auth';
    start.mockResolvedValue({
      authorizationUrl,
      browserNonce: 'test-nonce',
      maxAgeMs: 300_000,
    });

    await expect(
      controller.connect(
        'Bearer synthetic-session',
        'fixture-company',
        response,
      ),
    ).resolves.toEqual({ authorizationUrl });
    expect(start).toHaveBeenCalledWith(
      'Bearer synthetic-session',
      'fixture-company',
    );
    expect(response.cookie).toHaveBeenCalledWith(cookieName, 'test-nonce', {
      ...cookieOptions,
      maxAge: 300_000,
    });
  });

  it('sets no cookie if the setup operator is forbidden', async () => {
    const { controller, start, response } = fixture();
    start.mockRejectedValue(new ForbiddenException());

    await expect(
      controller.connect('Bearer forbidden-user', 'fixture-company', response),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(response.cookie).not.toHaveBeenCalled();
  });

  it('passes callback data and the named cookie to the service', async () => {
    const { controller, complete, response } = fixture();

    await expect(
      controller.callback(
        'test-state',
        'test-code',
        undefined,
        `other=unused; ${cookieName}=test-nonce`,
        response,
      ),
    ).resolves.toEqual({ connected: true });
    expect(complete).toHaveBeenCalledWith({
      state: 'test-state',
      code: 'test-code',
      error: undefined,
      browserNonce: 'test-nonce',
    });
    expect(response.clearCookie).toHaveBeenCalledWith(
      cookieName,
      cookieOptions,
    );
  });

  it.each([undefined, `${cookieName}=first; ${cookieName}=second`])(
    'passes no browser nonce when the cookie is missing or ambiguous',
    async (cookies) => {
      const { controller, complete, response } = fixture();
      complete.mockRejectedValue(new BadRequestException());

      await expect(
        controller.callback(
          'test-state',
          undefined,
          'access_denied',
          cookies,
          response,
        ),
      ).rejects.toBeInstanceOf(BadRequestException);
      expect(complete).toHaveBeenCalledWith({
        state: 'test-state',
        code: undefined,
        error: 'access_denied',
        browserNonce: undefined,
      });
      expect(response.clearCookie).not.toHaveBeenCalled();
    },
  );
});
