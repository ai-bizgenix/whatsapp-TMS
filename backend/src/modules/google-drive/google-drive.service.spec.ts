import { ForbiddenException, UnauthorizedException } from '@nestjs/common';
import { createHash, randomBytes } from 'node:crypto';
import type { Actor, CoreService } from '../core/core.service';
import {
  GoogleDriveProviderError,
  type GoogleDriveClient,
} from './google-drive.client';
import { GoogleDriveService } from './google-drive.service';

jest.mock('../../database/data-source', () => ({
  ensureDataSourceInitialized: jest.fn(),
}));

const setupId = '8fda1835-ad26-4d55-833d-6c1fbb8629ed';
const companyId = 'f227b8f2-d411-4b15-9622-210d31ed24a1';
const authorization = 'Bearer test-tms-session';
const googleAccount = 'connected-account';
const firstRefresh = 'test-first-refresh-token';
const folderId = 'reserved-folder-id';
const photoId = 'reserved-photo-id';
const ttlMs = 600_000;

function fixture() {
  const now = { ms: Date.UTC(2026, 0, 1) };
  const row = {
    google_account_id: null as string | null,
    folder_id: null as string | null,
    folder_ready: false,
    refresh_token_ciphertext: null as string | null,
  };
  let attemptId: string | undefined;
  let pending:
    | { hash: string; ciphertext: string; expires: number }
    | undefined;
  const query = jest.fn(async (sql: string, parameters: unknown[] = []) => {
    if (sql.includes('WITH started')) {
      const [newAttempt, hash, ciphertext, seconds] = parameters as [
        string,
        string,
        string,
        number,
      ];
      attemptId = newAttempt;
      pending = { hash, ciphertext, expires: now.ms + seconds * 1000 };
      return [{ id: true }];
    }
    if (sql.includes('WITH pending')) {
      if (
        !pending ||
        pending.hash !== parameters[0] ||
        pending.expires <= now.ms
      )
        return [];
      const consumed = pending;
      pending = undefined;
      return [
        {
          oauth_attempt_id: attemptId,
          oauth_session_ciphertext: consumed.ciphertext,
        },
      ];
    }
    if (sql.includes('WITH connected')) {
      const [callbackAttempt, account, ciphertext] = parameters as [
        string,
        string,
        string,
      ];
      if (
        callbackAttempt !== attemptId ||
        (row.google_account_id && row.google_account_id !== account)
      )
        return [];
      row.google_account_id = account;
      row.refresh_token_ciphertext = ciphertext;
      return [{ ...row }];
    }
    if (sql.startsWith('SELECT google_account_id')) return [{ ...row }];
    if (sql.includes('SET refresh_token_ciphertext = NULL')) {
      if (row.refresh_token_ciphertext === parameters[0])
        row.refresh_token_ciphertext = null;
      return [];
    }
    if (sql.includes('WITH rotated')) {
      if (
        row.refresh_token_ciphertext !== parameters[0] ||
        row.google_account_id !== parameters[2]
      )
        return [];
      row.refresh_token_ciphertext = parameters[1] as string;
      return [{ id: true }];
    }
    if (sql.includes('WITH reserved')) {
      if (
        row.folder_id ||
        row.google_account_id !== parameters[1] ||
        !row.refresh_token_ciphertext
      )
        return [];
      row.folder_id = parameters[0] as string;
      return [{ ...row }];
    }
    if (sql.includes('WITH ready')) {
      if (
        row.folder_id !== parameters[0] ||
        row.google_account_id !== parameters[1] ||
        !row.refresh_token_ciphertext
      )
        return [];
      row.folder_ready = true;
      return [{ id: true }];
    }
    throw new Error('Unexpected fixture query.');
  });
  const actor = { id: setupId, role: 'ADMIN' } as Actor;
  const core = {
    actor: jest.fn(async (header: string) => {
      if (header !== authorization) throw new UnauthorizedException();
      return actor;
    }),
    requireOwner: jest.fn((caller: Actor) => {
      if (caller.role !== 'ADMIN') throw new ForbiddenException();
    }),
    scoped: jest.fn(
      async (
        _caller: Actor,
        requested: string,
        ownerOnly: boolean,
        operation: (
          manager: { query: typeof query },
          scope: { companyId: string },
        ) => unknown,
      ) => {
        if (requested !== companyId || !ownerOnly)
          throw new ForbiddenException();
        return operation({ query }, { companyId });
      },
    ),
    db: jest.fn(async () => ({ query })),
  };

  let folderExists = false;
  const client: jest.Mocked<GoogleDriveClient> = {
    exchangeCode: jest.fn().mockResolvedValue({
      accessToken: 'callback-access',
      expiresIn: 3600,
      refreshToken: firstRefresh,
    }),
    getAccountId: jest.fn().mockResolvedValue(googleAccount),
    refreshAccessToken: jest
      .fn()
      .mockResolvedValue({ accessToken: 'refreshed-access', expiresIn: 3600 }),
    generateFolderId: jest.fn().mockResolvedValue(folderId),
    getFolder: jest.fn(async (_accessToken, id) =>
      folderExists ? { id, name: 'TMS Task Photos' } : null,
    ),
    createFolder: jest.fn(async (_accessToken, id) => {
      expect(row.folder_id).toBe(id);
      folderExists = true;
    }),
    generateFileId: jest.fn().mockResolvedValue(photoId),
    uploadTaskPhoto: jest.fn(),
    readTaskPhoto: jest.fn(),
  };

  const service = new GoogleDriveService(
    core as unknown as CoreService,
    client,
  );
  async function prepareCallback() {
    const started = await service.start(authorization, companyId);
    const url = new URL(started.authorizationUrl);
    return {
      started,
      url,
      callback: {
        state: url.searchParams.get('state'),
        code: 'google-code',
        browserNonce: started.browserNonce,
        error: undefined,
      },
    };
  }

  return {
    core,
    client,
    service,
    row,
    query,
    now,
    prepareCallback,
    pending: () => pending,
  };
}

describe('GoogleDriveService with an isolated singleton and Google client', () => {
  const env = { ...process.env };

  beforeEach(() => {
    process.env = {
      ...env,
      GOOGLE_DRIVE_CLIENT_ID: 'test-client-id',
      GOOGLE_DRIVE_CLIENT_SECRET: 'test-client-secret',
      GOOGLE_DRIVE_REDIRECT_URI:
        'https://tms.example.test/api/google-drive/callback',
      GOOGLE_DRIVE_TOKEN_ENCRYPTION_KEY: randomBytes(32).toString('base64'),
      GOOGLE_DRIVE_SETUP_USER_ID: setupId,
    };
  });

  afterEach(() => {
    process.env = env;
  });

  it('uses the connected private folder to reserve, upload, and read a photo', async () => {
    const { service, client, prepareCallback } = fixture();
    await service.complete((await prepareCallback()).callback);
    const photo = {
      bytes: Buffer.from([0xff, 0xd8, 0xff]),
      mime: 'image/jpeg',
      sha256: 'b'.repeat(64),
    };
    const download = {
      mime: photo.mime,
      size: photo.bytes.length,
      sha256: photo.sha256,
    };
    const saved = {
      fileId: photoId,
      webViewLink: `https://drive.google.com/file/d/${photoId}/view`,
    };
    client.uploadTaskPhoto.mockResolvedValueOnce(saved);
    client.readTaskPhoto.mockResolvedValueOnce(photo.bytes);

    await expect(service.reservePhotoFileId()).resolves.toBe(photoId);
    await expect(service.uploadTaskPhoto(photoId, photo)).resolves.toEqual(
      saved,
    );
    await expect(service.readTaskPhoto(photoId, download)).resolves.toEqual(
      photo.bytes,
    );
    expect(client.generateFileId).toHaveBeenCalledWith('refreshed-access');
    expect(client.uploadTaskPhoto).toHaveBeenCalledWith(
      'refreshed-access',
      folderId,
      photoId,
      photo,
    );
    expect(client.readTaskPhoto).toHaveBeenCalledWith(
      'refreshed-access',
      photoId,
      download,
    );
    expect(client.getFolder).toHaveBeenCalledWith('refreshed-access', folderId);
  });

  it('rejects a photo upload before mutating Drive if the configured folder is shared', async () => {
    const { service, client, prepareCallback } = fixture();
    await service.complete((await prepareCallback()).callback);
    client.getFolder.mockRejectedValueOnce(
      new GoogleDriveProviderError('folder_not_private'),
    );
    await expect(
      service.uploadTaskPhoto(photoId, {
        bytes: Buffer.from([0xff, 0xd8, 0xff]),
        mime: 'image/jpeg',
        sha256: 'b'.repeat(64),
      }),
    ).rejects.toThrow('must be private');
    expect(client.uploadTaskPhoto).not.toHaveBeenCalled();
  });

  it('maps a missing Drive photo to a response without provider details', async () => {
    const { service, client, prepareCallback } = fixture();
    await service.complete((await prepareCallback()).callback);
    client.readTaskPhoto.mockRejectedValueOnce(
      new GoogleDriveProviderError('not_found'),
    );
    await expect(
      service.readTaskPhoto(photoId, { mime: 'image/jpeg', size: 3 }),
    ).rejects.toMatchObject({ status: 404, message: 'Photo not found.' });
  });

  it('requires the designated Admin with active company access before recording state', async () => {
    const { service, core, query, client } = fixture();
    await expect(service.start(undefined, companyId)).rejects.toMatchObject({
      status: 401,
    });
    core.actor.mockResolvedValueOnce({
      id: setupId,
      role: 'EMPLOYEE',
    } as Actor);
    await expect(service.start(authorization, companyId)).rejects.toMatchObject(
      { status: 403 },
    );
    core.actor.mockResolvedValueOnce({ id: companyId, role: 'ADMIN' } as Actor);
    await expect(service.start(authorization, companyId)).rejects.toMatchObject(
      { status: 403 },
    );
    await expect(service.start(authorization, setupId)).rejects.toMatchObject({
      status: 403,
    });
    expect(query).not.toHaveBeenCalled();
    expect(client.exchangeCode).not.toHaveBeenCalled();
  });

  it('uses the registered callback, one scope, offline access, PKCE and encrypted stored state', async () => {
    const { prepareCallback, pending, core, service, client, row } = fixture();
    const { started, url, callback } = await prepareCallback();
    expect(url.origin).toBe('https://accounts.google.com');
    expect(url.searchParams.get('scope')).toBe(
      'https://www.googleapis.com/auth/drive.file',
    );
    expect(url.searchParams.get('redirect_uri')).toBe(
      process.env.GOOGLE_DRIVE_REDIRECT_URI,
    );
    expect(url.searchParams.get('access_type')).toBe('offline');
    expect(url.searchParams.get('code_challenge_method')).toBe('S256');
    expect(url.searchParams.has('client_secret')).toBe(false);
    expect(started.maxAgeMs).toBe(ttlMs);
    expect(pending()?.hash).toMatch(/^[0-9a-f]{64}$/);
    expect(pending()?.hash).not.toBe(callback.state);
    expect(pending()?.ciphertext).toMatch(/^v1\./);
    expect(pending()?.ciphertext).not.toContain(authorization);

    await service.complete(callback);
    expect(core.actor).toHaveBeenCalledTimes(3);
    const verifier = client.exchangeCode.mock.calls[0][2];
    expect(url.searchParams.get('code_challenge')).toBe(
      createHash('sha256').update(verifier).digest('base64url'),
    );
    expect(row.refresh_token_ciphertext).toMatch(/^v1\./);
    expect(row.refresh_token_ciphertext).not.toContain(firstRefresh);
    expect(row).toMatchObject({
      google_account_id: googleAccount,
      folder_id: folderId,
      folder_ready: true,
    });
    expect(client.createFolder).toHaveBeenCalledWith(
      'callback-access',
      folderId,
    );
    expect(pending()).toBeUndefined();
  });

  it('rejects malformed, mismatched, mismatched-browser, and expired state before contacting the provider', async () => {
    const { prepareCallback, now, service, client } = fixture();
    const { callback } = await prepareCallback();
    await expect(
      service.complete({ ...callback, state: [callback.state] }),
    ).rejects.toMatchObject({ status: 400 });
    await expect(
      service.complete({ ...callback, state: 'q'.repeat(43) }),
    ).rejects.toMatchObject({ status: 400 });
    await expect(
      service.complete({ ...callback, browserNonce: 'w'.repeat(43) }),
    ).rejects.toMatchObject({ status: 400 });
    await expect(
      service.complete({ ...callback, code: [callback.code] }),
    ).rejects.toMatchObject({ status: 400 });
    now.ms += ttlMs;
    await expect(service.complete(callback)).rejects.toMatchObject({
      status: 400,
    });
    expect(client.exchangeCode).not.toHaveBeenCalled();
  });

  it('consumes a state before exchange, so concurrent or later callbacks cannot replay it', async () => {
    const { service, client, prepareCallback } = fixture();
    const { callback } = await prepareCallback();
    const results = await Promise.allSettled([
      service.complete(callback),
      service.complete(callback),
    ]);
    expect(
      results.filter((result) => result.status === 'fulfilled'),
    ).toHaveLength(1);
    expect(results).toContainEqual(
      expect.objectContaining({
        status: 'rejected',
        reason: expect.objectContaining({ status: 400 }),
      }),
    );
    await expect(service.complete(callback)).rejects.toMatchObject({
      status: 400,
    });
    expect(client.exchangeCode).toHaveBeenCalledTimes(1);
  });

  it('prevents a superseded callback from replacing the connection', async () => {
    const { service, client, prepareCallback, row } = fixture();
    const { callback } = await prepareCallback();
    client.exchangeCode.mockImplementationOnce(async () => {
      await service.start(authorization, companyId);
      return {
        accessToken: 'stale-access',
        expiresIn: 3600,
        refreshToken: firstRefresh,
      };
    });
    await expect(service.complete(callback)).rejects.toMatchObject({
      status: 409,
    });
    expect(row.refresh_token_ciphertext).toBeNull();
    expect(client.createFolder).not.toHaveBeenCalled();
  });

  it('rechecks membership and a live TMS session before exchanging a valid callback', async () => {
    const { service, client, core, prepareCallback } = fixture();
    const { callback } = await prepareCallback();
    core.scoped.mockRejectedValueOnce(new ForbiddenException());
    await expect(service.complete(callback)).rejects.toMatchObject({
      status: 403,
    });
    const fresh = await prepareCallback();
    core.actor.mockRejectedValueOnce(new UnauthorizedException());
    await expect(service.complete(fresh.callback)).rejects.toMatchObject({
      status: 401,
    });
    expect(client.exchangeCode).not.toHaveBeenCalled();
  });

  it('consumes a consent denial and never exposes provider error text', async () => {
    const { service, client, prepareCallback } = fixture();
    const { callback } = await prepareCallback();
    await expect(
      service.complete({
        ...callback,
        code: undefined,
        error: 'access_denied',
      }),
    ).rejects.toThrow('Google Drive authorization was declined.');
    await expect(service.complete(callback)).rejects.toMatchObject({
      status: 400,
    });
    expect(client.exchangeCode).not.toHaveBeenCalled();
  });

  it('refreshes using the sealed token, persists a rotated token, and reuses the private folder', async () => {
    const { service, prepareCallback, client, row } = fixture();
    await service.complete((await prepareCallback()).callback);
    const previous = row.refresh_token_ciphertext;
    const rotated = 'test-replacement-refresh';
    client.refreshAccessToken.mockResolvedValueOnce({
      accessToken: 'fresh',
      expiresIn: 3600,
      refreshToken: rotated,
    });
    await expect(service.getStorageContext()).resolves.toEqual({
      accessToken: 'fresh',
      folderId,
    });
    expect(client.refreshAccessToken.mock.calls[0][1]).toBe(firstRefresh);
    expect(row.refresh_token_ciphertext).not.toBe(previous);
    expect(row.refresh_token_ciphertext).not.toContain(rotated);
    await service.getStorageContext();
    expect(client.refreshAccessToken.mock.calls[1][1]).toBe(rotated);
    expect(client.createFolder).toHaveBeenCalledTimes(1);
  });

  it('clears an invalid refresh token, preserves the folder anchor, and reconnects only the original account', async () => {
    const { service, prepareCallback, client, row } = fixture();
    await service.complete((await prepareCallback()).callback);
    client.refreshAccessToken.mockRejectedValueOnce(
      new GoogleDriveProviderError('invalid_grant'),
    );
    await expect(service.getStorageContext()).rejects.toThrow(
      'Reconnect Google Drive',
    );
    expect(row.refresh_token_ciphertext).toBeNull();
    expect(row).toMatchObject({
      google_account_id: googleAccount,
      folder_id: folderId,
    });
    await expect(service.getStorageContext()).rejects.toMatchObject({
      status: 503,
    });
    expect(client.refreshAccessToken).toHaveBeenCalledTimes(1);
    client.getAccountId.mockResolvedValueOnce('different-account');
    await expect(
      service.complete((await prepareCallback()).callback),
    ).rejects.toMatchObject({ status: 409 });
    await service.complete((await prepareCallback()).callback);
    expect(client.createFolder).toHaveBeenCalledTimes(1);
  });

  it('resumes folder creation with the reserved ID after a provider failure', async () => {
    const { service, prepareCallback, client, row } = fixture();
    client.createFolder.mockRejectedValueOnce(
      new GoogleDriveProviderError('unavailable'),
    );
    await expect(
      service.complete((await prepareCallback()).callback),
    ).rejects.toMatchObject({ status: 503 });
    expect(row).toMatchObject({ folder_id: folderId, folder_ready: false });
    await expect(service.getStorageContext()).resolves.toMatchObject({
      folderId,
    });
    expect(client.generateFolderId).toHaveBeenCalledTimes(1);
    expect(client.createFolder.mock.calls.map(([, id]) => id)).toEqual([
      folderId,
      folderId,
    ]);
    expect(row.folder_ready).toBe(true);
  });

  it('verifies the reserved folder when a competing create already created it', async () => {
    const { service, prepareCallback, client, row } = fixture();
    client.getFolder.mockResolvedValueOnce(null).mockResolvedValueOnce({
      id: folderId,
      name: 'TMS Task Photos',
    });
    client.createFolder.mockRejectedValueOnce(
      new GoogleDriveProviderError('conflict'),
    );
    await expect(
      service.complete((await prepareCallback()).callback),
    ).resolves.toBeUndefined();
    expect(client.getFolder).toHaveBeenNthCalledWith(
      2,
      'callback-access',
      folderId,
    );
    expect(row.folder_ready).toBe(true);
  });

  it('does not accept a non-private folder or replace a missing confirmed folder', async () => {
    const { service, prepareCallback, client } = fixture();
    await service.complete((await prepareCallback()).callback);
    client.getFolder.mockRejectedValueOnce(
      new GoogleDriveProviderError('folder_not_private'),
    );
    await expect(service.getStorageContext()).rejects.toThrow(
      'must be private',
    );
    client.getFolder.mockResolvedValueOnce(null);
    await expect(service.getStorageContext()).rejects.toThrow('Restore access');
    expect(client.createFolder).toHaveBeenCalledTimes(1);
  });

  it('fails closed on changed encryption keys and never sends unreadable credentials to Google', async () => {
    const { service, prepareCallback, client } = fixture();
    await service.complete((await prepareCallback()).callback);
    process.env.GOOGLE_DRIVE_TOKEN_ENCRYPTION_KEY =
      randomBytes(32).toString('base64');
    await expect(service.getStorageContext()).rejects.toThrow(
      'Google Drive credentials are unavailable.',
    );
    expect(client.refreshAccessToken).not.toHaveBeenCalled();
  });
});
