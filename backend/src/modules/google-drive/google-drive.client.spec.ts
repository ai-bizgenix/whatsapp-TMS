import { createHash } from 'node:crypto';
import {
  GoogleDriveClient,
  GoogleDriveProviderError,
  googleDriveScope,
} from './google-drive.client';

const config = {
  clientId: 'test-client',
  clientSecret: 'test-client-secret',
  redirectUri: 'https://tms.invalid/api/google-drive/callback',
};
const accessToken = 'mock-access-token';
const refreshToken = 'mock-refresh-token';
const folderId = 'mock-folder-id';
const folder = {
  id: folderId,
  name: 'TMS Task Photos',
  mimeType: 'application/vnd.google-apps.folder',
  trashed: false,
  ownedByMe: true,
  shared: false,
};
const owner = { type: 'user', role: 'owner' };
const linkViewer = {
  type: 'anyone',
  role: 'reader',
  allowFileDiscovery: false,
};
const fileId = 'mock-photo-id';
const photoBytes = Buffer.from([0xff, 0xd8, 0xff, 0x80, 0x00]);
const sha256 = createHash('sha256').update(photoBytes).digest('hex');
const photoUpload = { bytes: photoBytes, mime: 'image/jpeg', sha256 };
const photoDownload = {
  mime: photoUpload.mime,
  size: photoBytes.length,
  sha256,
};
const webViewLink = `https://drive.google.com/file/d/${fileId}/view?resourcekey=0-Key%2Dxyz&usp=drive_link`;
const savedPhoto = {
  id: fileId,
  parents: [folderId],
  ownedByMe: true,
  trashed: false,
  mimeType: photoUpload.mime,
  size: String(photoBytes.length),
  sha256Checksum: sha256,
  appProperties: { tmsPhotoSha256: sha256 },
  webViewLink,
};

function json(data: unknown, status = 200) {
  return new Response(JSON.stringify(data), { status });
}

describe('Google Drive client', () => {
  const client = new GoogleDriveClient();
  let fetchMock: jest.SpyInstance<
    ReturnType<typeof fetch>,
    Parameters<typeof fetch>
  >;

  beforeEach(() => {
    fetchMock = jest
      .spyOn(globalThis, 'fetch')
      .mockRejectedValue(new Error('Unexpected fetch'));
  });

  afterEach(() => jest.restoreAllMocks());

  function sentRequest(index = 0) {
    return new Request(...fetchMock.mock.calls[index]);
  }

  it('sends the code, exact redirect and PKCE verifier to the token endpoint', async () => {
    fetchMock.mockResolvedValue(
      json({
        access_token: accessToken,
        refresh_token: refreshToken,
        expires_in: 3_600,
        scope: googleDriveScope,
        token_type: 'Bearer',
      }),
    );
    await expect(
      client.exchangeCode(config, 'test-code', 'test-verifier'),
    ).resolves.toEqual({
      accessToken,
      refreshToken,
      expiresIn: 3_600,
    });

    const request = sentRequest();
    expect(request.url).toBe('https://oauth2.googleapis.com/token');
    expect(request.method).toBe('POST');
    expect(request.redirect).toBe('error');
    expect(request.headers.get('content-type')).toMatch(
      /^application\/x-www-form-urlencoded/,
    );
    expect(
      Object.fromEntries(new URLSearchParams(await request.text())),
    ).toEqual({
      client_id: config.clientId,
      client_secret: config.clientSecret,
      grant_type: 'authorization_code',
      code: 'test-code',
      code_verifier: 'test-verifier',
      redirect_uri: config.redirectUri,
    });
  });

  it('refreshes a token and allows Google to omit a replacement refresh token', async () => {
    fetchMock.mockResolvedValue(
      json({ access_token: accessToken, expires_in: 3_600 }),
    );
    await expect(
      client.refreshAccessToken(config, refreshToken),
    ).resolves.toEqual({
      accessToken,
      expiresIn: 3_600,
    });
    expect(
      Object.fromEntries(new URLSearchParams(await sentRequest().text())),
    ).toEqual({
      client_id: config.clientId,
      client_secret: config.clientSecret,
      grant_type: 'refresh_token',
      refresh_token: refreshToken,
    });
  });

  it('classifies revoked credentials without copying provider details', async () => {
    fetchMock.mockResolvedValue(
      json({ error: 'invalid_grant', error_description: refreshToken }, 400),
    );
    await expect(
      client.refreshAccessToken(config, refreshToken),
    ).rejects.toMatchObject({
      name: 'GoogleDriveProviderError',
      kind: 'invalid_grant',
      message: 'Google Drive request failed (invalid_grant).',
    });
  });

  it('rejects a response containing an unexpected OAuth scope', async () => {
    fetchMock.mockResolvedValue(
      json({
        access_token: accessToken,
        expires_in: 3_600,
        scope: 'https://www.googleapis.com/auth/drive',
      }),
    );
    await expect(
      client.refreshAccessToken(config, refreshToken),
    ).rejects.toMatchObject({ kind: 'invalid_response' });
  });

  it('reads only the permission identity of the authorized Google account', async () => {
    fetchMock.mockResolvedValue(json({ user: { permissionId: '123456789' } }));
    await expect(client.getAccountId(accessToken)).resolves.toBe('123456789');
    const request = sentRequest();
    const url = new URL(request.url);
    expect(url.origin + url.pathname).toBe(
      'https://www.googleapis.com/drive/v3/about',
    );
    expect(url.searchParams.get('fields')).toBe('user(permissionId)');
    expect(request.headers.get('authorization')).toBe(`Bearer ${accessToken}`);
  });

  it('uses a reserved folder ID to create a folder in My Drive with its default private access', async () => {
    fetchMock
      .mockResolvedValueOnce(json({ ids: [folderId] }))
      .mockResolvedValueOnce(json({ id: folderId }));
    const id = await client.generateFolderId(accessToken);
    await client.createFolder(accessToken, id);

    expect(id).toBe(folderId);
    expect(sentRequest().url).toBe(
      'https://www.googleapis.com/drive/v3/files/generateIds?count=1&space=drive&type=files',
    );
    const create = sentRequest(1);
    expect(create.url).toBe(
      'https://www.googleapis.com/drive/v3/files?fields=id',
    );
    expect(create.method).toBe('POST');
    expect(await create.json()).toEqual({
      id: folderId,
      name: 'TMS Task Photos',
      mimeType: 'application/vnd.google-apps.folder',
    });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('distinguishes a conflict so the service can read the already-created folder', async () => {
    fetchMock.mockResolvedValue(
      json({ error: { message: 'provider details' } }, 409),
    );
    await expect(
      client.createFolder(accessToken, folderId),
    ).rejects.toMatchObject({ kind: 'conflict' });
  });

  it('returns an existing owner-only folder by ID without mutating its permissions', async () => {
    fetchMock
      .mockResolvedValueOnce(json(folder))
      .mockResolvedValueOnce(json({ permissions: [owner] }));
    await expect(client.getFolder(accessToken, folderId)).resolves.toEqual({
      id: folderId,
      name: 'TMS Task Photos',
    });
    expect(sentRequest().method).toBe('GET');
    const permissions = sentRequest(1);
    expect(permissions.method).toBe('GET');
    expect(new URL(permissions.url).pathname).toBe(
      `/drive/v3/files/${folderId}/permissions`,
    );
  });

  it('verifies the owner ACL when Drive omits the summary sharing flag', async () => {
    fetchMock
      .mockResolvedValueOnce(json({ ...folder, shared: undefined }))
      .mockResolvedValueOnce(json({ permissions: [owner] }));
    await expect(client.getFolder(accessToken, folderId)).resolves.toEqual({
      id: folderId,
      name: 'TMS Task Photos',
    });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it.each([
    [{ ...folder, shared: true }, { permissions: [owner] }],
    [{ ...folder, ownedByMe: false }, { permissions: [owner] }],
    [folder, { permissions: [owner, { type: 'anyone', role: 'reader' }] }],
    [folder, { permissions: [owner, { type: 'domain', role: 'reader' }] }],
    [folder, { permissions: [owner, { type: 'user', role: 'reader' }] }],
    [folder, { permissions: [owner], nextPageToken: 'another-page' }],
  ])(
    'fails closed for shared, unowned, or incompletely verified folders',
    async (record, permissions) => {
      fetchMock
        .mockResolvedValueOnce(json(record))
        .mockResolvedValueOnce(json(permissions));
      await expect(
        client.getFolder(accessToken, folderId),
      ).rejects.toMatchObject({ kind: 'folder_not_private' });
    },
  );

  it('distinguishes a missing folder from a rejected access token', async () => {
    fetchMock
      .mockResolvedValueOnce(json({}, 404))
      .mockResolvedValueOnce(json({}, 401));
    await expect(client.getFolder(accessToken, folderId)).resolves.toBeNull();
    await expect(client.getFolder(accessToken, folderId)).rejects.toMatchObject(
      { kind: 'unauthorized' },
    );
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('rejects a malformed folder ID before constructing a provider request', async () => {
    await expect(
      client.getFolder(accessToken, '../another-endpoint'),
    ).rejects.toMatchObject({ kind: 'invalid_response' });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('maps transport failure to a bounded, sanitized error', async () => {
    fetchMock.mockRejectedValue(new Error(refreshToken));
    const result = client.refreshAccessToken(config, refreshToken);
    await expect(result).rejects.toBeInstanceOf(GoogleDriveProviderError);
    await expect(result).rejects.toMatchObject({
      kind: 'unavailable',
      message: 'Google Drive request failed (unavailable).',
    });
    expect(fetchMock.mock.calls[0][1]?.signal).toBeInstanceOf(AbortSignal);
  });

  it('uploads the exact image under the reserved ID and only shares the photo', async () => {
    fetchMock
      .mockResolvedValueOnce(json({ ...savedPhoto, webViewLink: undefined }))
      .mockResolvedValueOnce(json({ permissions: [owner] }))
      .mockResolvedValueOnce(json(linkViewer))
      .mockResolvedValueOnce(json(savedPhoto));
    await expect(
      client.uploadTaskPhoto(accessToken, folderId, fileId, photoUpload),
    ).resolves.toEqual({ fileId, webViewLink });

    const upload = sentRequest();
    const url = new URL(upload.url);
    expect(url.origin + url.pathname).toBe(
      'https://www.googleapis.com/upload/drive/v3/files',
    );
    expect(url.searchParams.get('uploadType')).toBe('multipart');
    expect(upload.method).toBe('POST');
    expect(upload.headers.get('authorization')).toBe(`Bearer ${accessToken}`);
    const contentType = upload.headers.get('content-type');
    expect(contentType).toMatch(/^multipart\/related; boundary=tms-[a-f0-9]+$/);
    const boundary = contentType.split('boundary=')[1];
    const expectedMetadata = {
      id: fileId,
      name: `task-photo-${fileId}.jpg`,
      parents: [folderId],
      mimeType: 'image/jpeg',
      appProperties: { tmsPhotoSha256: sha256 },
    };
    expect(Buffer.from(await upload.arrayBuffer())).toEqual(
      Buffer.concat([
        Buffer.from(
          `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify(expectedMetadata)}\r\n`,
        ),
        Buffer.from(`--${boundary}\r\nContent-Type: image/jpeg\r\n\r\n`),
        photoBytes,
        Buffer.from(`\r\n--${boundary}--\r\n`),
      ]),
    );

    const sharingPath = `/drive/v3/files/${fileId}/permissions`;
    expect(new URL(sentRequest(1).url).pathname).toBe(sharingPath);
    const changePermission = sentRequest(2);
    expect(changePermission.method).toBe('POST');
    expect(new URL(changePermission.url).pathname).toBe(sharingPath);
    expect(await changePermission.json()).toEqual(linkViewer);
    expect(new URL(sentRequest(3).url).pathname).toBe(
      `/drive/v3/files/${fileId}`,
    );
    expect(fetchMock).toHaveBeenCalledTimes(4);
  });

  it.each([409, 503])(
    'recovers a create response of %s by looking up the reserved file',
    async (status) => {
      fetchMock
        .mockResolvedValueOnce(json({}, status))
        .mockResolvedValueOnce(
          json({ ...savedPhoto, sha256Checksum: undefined }),
        )
        .mockResolvedValueOnce(json({ permissions: [owner, linkViewer] }));
      await expect(
        client.uploadTaskPhoto(accessToken, folderId, fileId, photoUpload),
      ).resolves.toEqual({ fileId, webViewLink });
      expect(new URL(sentRequest(1).url).pathname).toBe(
        `/drive/v3/files/${fileId}`,
      );
      expect(
        fetchMock.mock.calls.map((_, index) => sentRequest(index).method),
      ).toEqual(['POST', 'GET', 'GET']);
    },
  );

  it.each([
    { parents: ['another-folder'] },
    { ownedByMe: false },
    { size: '1024' },
    { sha256Checksum: 'wrong-checksum' },
  ])(
    'rejects a reserved file whose returned metadata disagrees with the photo',
    async (change) => {
      fetchMock
        .mockResolvedValueOnce(json({}, 409))
        .mockResolvedValueOnce(json({ ...savedPhoto, ...change }));
      await expect(
        client.uploadTaskPhoto(accessToken, folderId, fileId, photoUpload),
      ).rejects.toMatchObject({ kind: 'invalid_response' });
      expect(fetchMock).toHaveBeenCalledTimes(2);
    },
  );

  it('recovers a permission timeout only when the requested permission is present', async () => {
    fetchMock
      .mockResolvedValueOnce(json(savedPhoto))
      .mockResolvedValueOnce(json({ permissions: [owner] }))
      .mockRejectedValueOnce(new Error('timed out'))
      .mockResolvedValueOnce(json({ permissions: [owner, linkViewer] }))
      .mockResolvedValueOnce(json(savedPhoto));
    await expect(
      client.uploadTaskPhoto(accessToken, folderId, fileId, photoUpload),
    ).resolves.toEqual({ fileId, webViewLink });
    expect(sentRequest(3).method).toBe('GET');
    expect(new URL(sentRequest(3).url).pathname).toBe(
      `/drive/v3/files/${fileId}/permissions`,
    );
  });

  it('does not return a viewer URL when file-level permission is denied', async () => {
    fetchMock
      .mockResolvedValueOnce(json(savedPhoto))
      .mockResolvedValueOnce(json({ permissions: [owner] }))
      .mockResolvedValueOnce(json({}, 403));
    await expect(
      client.uploadTaskPhoto(accessToken, folderId, fileId, photoUpload),
    ).rejects.toMatchObject({ kind: 'forbidden' });
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it('does not repair unrelated sharing changes to a reserved file', async () => {
    fetchMock
      .mockResolvedValueOnce(json({}, 409))
      .mockResolvedValueOnce(json(savedPhoto))
      .mockResolvedValueOnce(
        json({
          permissions: [owner, { ...linkViewer, allowFileDiscovery: true }],
        }),
      );
    await expect(
      client.uploadTaskPhoto(accessToken, folderId, fileId, photoUpload),
    ).rejects.toMatchObject({ kind: 'invalid_response' });
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it.each([
    'http://drive.google.com/photo',
    'https://drive.google.com.invalid/photo',
    'https://drive.google.com@invalid/photo',
    'https://drive.google.com/\\@invalid/photo',
  ])(
    'rejects an unsafe returned photo URL before handing it to the caller',
    async (url) => {
      fetchMock
        .mockResolvedValueOnce(json({ ...savedPhoto, webViewLink: url }))
        .mockResolvedValueOnce(json({ permissions: [owner, linkViewer] }));
      await expect(
        client.uploadTaskPhoto(accessToken, folderId, fileId, photoUpload),
      ).rejects.toMatchObject({ kind: 'invalid_response' });
    },
  );

  it('retrieves the exact stored photo through the authenticated media API', async () => {
    fetchMock.mockResolvedValueOnce(
      new Response(Uint8Array.from(photoBytes), {
        headers: { 'Content-Type': 'image/jpeg' },
      }),
    );
    await expect(
      client.readTaskPhoto(accessToken, fileId, photoDownload),
    ).resolves.toEqual(photoBytes);
    const download = sentRequest();
    expect(download.url).toBe(
      `https://www.googleapis.com/drive/v3/files/${fileId}?alt=media`,
    );
    expect(download.headers.get('authorization')).toBe(`Bearer ${accessToken}`);
    expect(download.redirect).toBe('error');
  });

  it.each([
    [Buffer.from([0xff, 0xd8, 0xff, 0x80, 0x00, 0x00]), 'image/jpeg'],
    [Buffer.from([0xff, 0xd8, 0xff, 0x80]), 'image/jpeg'],
    [Buffer.from([0xff, 0xd8, 0xff, 0x00, 0x00]), 'image/jpeg'],
    [photoBytes, 'text/html'],
  ])(
    'rejects a photo download with unexpected bytes, size, or MIME',
    async (bytes, mime) => {
      fetchMock.mockResolvedValueOnce(
        new Response(Uint8Array.from(bytes), {
          headers: { 'Content-Type': mime },
        }),
      );
      await expect(
        client.readTaskPhoto(accessToken, fileId, photoDownload),
      ).rejects.toMatchObject({ kind: 'invalid_response' });
    },
  );
});
