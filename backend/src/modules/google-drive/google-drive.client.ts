import { Injectable } from '@nestjs/common';
import { createHash, randomBytes } from 'node:crypto';
import { isDrivePhotoLink } from './google-drive-photo-link';

const tokenUrl = 'https://oauth2.googleapis.com/token';
const driveUrl = 'https://www.googleapis.com/drive/v3/';
const uploadUrl = 'https://www.googleapis.com/upload/drive/v3/files';
const requestTimeoutMs = 6_000;
const folderMimeType = 'application/vnd.google-apps.folder';
const photoFields =
  'id,parents,ownedByMe,trashed,mimeType,size,sha256Checksum,appProperties,webViewLink';
const photoPermissionFields = 'type,role,allowFileDiscovery';
const linkViewer = {
  type: 'anyone',
  role: 'reader',
  allowFileDiscovery: false,
};
const photoExtensions = new Map([
  ['image/jpeg', 'jpg'],
  ['image/png', 'png'],
  ['image/webp', 'webp'],
]);
export const googleDriveScope = 'https://www.googleapis.com/auth/drive.file';
export const googleDriveFolderName = 'TMS Task Photos';

export type GoogleDriveOAuthConfig = {
  clientId: string;
  clientSecret: string;
  redirectUri: string;
};

export type GoogleDriveTokens = {
  accessToken: string;
  expiresIn: number;
  refreshToken?: string;
};

export type GoogleDriveFolder = { id: string; name: string };
export type GoogleDrivePhotoUpload = {
  bytes: Buffer;
  mime: string;
  sha256: string;
};
export type GoogleDrivePhotoReference = { fileId: string; webViewLink: string };
export type GoogleDrivePhotoDownload = {
  mime: string;
  size: number;
  sha256?: string;
};

type ProviderErrorKind =
  | 'invalid_grant'
  | 'unauthorized'
  | 'forbidden'
  | 'conflict'
  | 'unavailable'
  | 'invalid_response'
  | 'not_found'
  | 'folder_not_private';

export class GoogleDriveProviderError extends Error {
  constructor(readonly kind: ProviderErrorKind) {
    super(`Google Drive request failed (${kind}).`);
    this.name = 'GoogleDriveProviderError';
  }
}

function asObject(value: unknown): Record<string, unknown> | undefined {
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    return value as Record<string, unknown>;
  }
}

function validId(value: unknown): value is string {
  return typeof value === 'string' && /^[A-Za-z0-9_-]{1,256}$/.test(value);
}

function validToken(value: unknown): value is string {
  return typeof value === 'string' && /^[!-~]{1,4096}$/.test(value);
}

function filePath(id: string) {
  if (!validId(id)) throw new GoogleDriveProviderError('invalid_response');
  return `files/${id}`;
}

function driveHeaders(accessToken: string) {
  if (!validToken(accessToken))
    throw new GoogleDriveProviderError('invalid_response');
  return new Headers({ Authorization: `Bearer ${accessToken}` });
}

function validPhotoSize(size: number) {
  return Number.isSafeInteger(size) && size > 0 && size <= 2 * 1024 * 1024;
}

function validSha256(value: string) {
  return /^[a-f0-9]{64}$/.test(value);
}

function drivePhotoLink(value: unknown): string {
  if (!isDrivePhotoLink(value)) {
    throw new GoogleDriveProviderError('invalid_response');
  }
  return value;
}

function verifyUploadedPhoto(
  file: Record<string, unknown>,
  fileId: string,
  folderId: string,
  photo: GoogleDrivePhotoUpload,
) {
  if (
    file.id !== fileId ||
    file.ownedByMe !== true ||
    file.trashed !== false ||
    file.mimeType !== photo.mime ||
    file.size !== String(photo.bytes.length) ||
    !Array.isArray(file.parents) ||
    file.parents.length !== 1 ||
    file.parents[0] !== folderId ||
    (file.sha256Checksum !== undefined
      ? file.sha256Checksum !== photo.sha256
      : asObject(file.appProperties)?.tmsPhotoSha256 !== photo.sha256)
  ) {
    throw new GoogleDriveProviderError('invalid_response');
  }
}

function isLinkViewer(permission: Record<string, unknown>) {
  return (
    permission.type === linkViewer.type &&
    permission.role === linkViewer.role &&
    permission.allowFileDiscovery === linkViewer.allowFileDiscovery
  );
}

function mayHaveSucceeded(failure: unknown) {
  return (
    failure instanceof GoogleDriveProviderError &&
    (failure.kind === 'conflict' ||
      failure.kind === 'unavailable' ||
      failure.kind === 'invalid_response')
  );
}

async function request(url: string | URL, init: RequestInit = {}) {
  try {
    return await fetch(url, {
      ...init,
      redirect: 'error',
      signal: AbortSignal.timeout(requestTimeoutMs),
    });
  } catch {
    throw new GoogleDriveProviderError('unavailable');
  }
}

async function jsonObject(response: Response) {
  const value: unknown = await response.json().catch(() => null);
  const payload = asObject(value);
  if (!payload) throw new GoogleDriveProviderError('invalid_response');
  return payload;
}

function requireSuccess(response: Response) {
  if (response.ok) return;
  switch (response.status) {
    case 401:
      throw new GoogleDriveProviderError('unauthorized');
    case 403:
      throw new GoogleDriveProviderError('forbidden');
    case 409:
      throw new GoogleDriveProviderError('conflict');
    default:
      throw new GoogleDriveProviderError(
        response.status === 429 || response.status >= 500
          ? 'unavailable'
          : 'invalid_response',
      );
  }
}

async function driveRequest(
  path: string,
  accessToken: string,
  query: Record<string, string>,
  body?: Record<string, string | boolean>,
) {
  const url = new URL(path, driveUrl);
  url.search = new URLSearchParams(query).toString();
  const headers = driveHeaders(accessToken);
  if (!body) return request(url, { headers });
  headers.set('Content-Type', 'application/json');
  return request(url, { method: 'POST', headers, body: JSON.stringify(body) });
}

async function getPhotoMetadata(accessToken: string, path: string) {
  const response = await driveRequest(path, accessToken, {
    fields: photoFields,
  });
  if (response.status === 404) return null;
  requireSuccess(response);
  return jsonObject(response);
}

async function readPhotoLinkPermission(accessToken: string, path: string) {
  const response = await driveRequest(`${path}/permissions`, accessToken, {
    fields: `nextPageToken,permissions(${photoPermissionFields})`,
  });
  requireSuccess(response);
  const { permissions, nextPageToken } = await jsonObject(response);
  if (!Array.isArray(permissions) || nextPageToken !== undefined)
    throw new GoogleDriveProviderError('invalid_response');

  let linked = false;
  for (const entry of permissions) {
    const permission = asObject(entry);
    if (
      !permission ||
      typeof permission.type !== 'string' ||
      typeof permission.role !== 'string'
    )
      throw new GoogleDriveProviderError('invalid_response');
    if (permission.type !== 'anyone') continue;
    if (linked || !isLinkViewer(permission))
      throw new GoogleDriveProviderError('invalid_response');
    linked = true;
  }
  return linked;
}

async function sharePhotoByLink(accessToken: string, path: string) {
  try {
    const response = await driveRequest(
      `${path}/permissions`,
      accessToken,
      { fields: photoPermissionFields },
      linkViewer,
    );
    requireSuccess(response);
    if (!isLinkViewer(await jsonObject(response)))
      throw new GoogleDriveProviderError('invalid_response');
  } catch (failure) {
    if (
      !mayHaveSucceeded(failure) ||
      !(await readPhotoLinkPermission(accessToken, path))
    )
      throw failure;
  }
}

async function requestTokens(
  config: GoogleDriveOAuthConfig,
  grant: Record<string, string>,
): Promise<GoogleDriveTokens> {
  const response = await request(tokenUrl, {
    method: 'POST',
    body: new URLSearchParams({
      client_id: config.clientId,
      client_secret: config.clientSecret,
      ...grant,
    }),
  });
  if (response.status === 400 || response.status === 401) {
    const value: unknown = await response.json().catch(() => null);
    if (asObject(value)?.error === 'invalid_grant') {
      throw new GoogleDriveProviderError('invalid_grant');
    }
  }
  requireSuccess(response);
  const {
    access_token: accessToken,
    expires_in: expiresIn,
    refresh_token: refreshToken,
    scope,
    token_type: tokenType,
  } = await jsonObject(response);
  if (
    !validToken(accessToken) ||
    typeof expiresIn !== 'number' ||
    !Number.isSafeInteger(expiresIn) ||
    expiresIn <= 0 ||
    (refreshToken !== undefined && !validToken(refreshToken)) ||
    (scope !== undefined && scope !== googleDriveScope) ||
    (tokenType !== undefined &&
      (typeof tokenType !== 'string' || tokenType.toLowerCase() !== 'bearer'))
  ) {
    throw new GoogleDriveProviderError('invalid_response');
  }
  return {
    accessToken,
    expiresIn,
    ...(validToken(refreshToken) ? { refreshToken } : {}),
  };
}

@Injectable()
export class GoogleDriveClient {
  exchangeCode(
    config: GoogleDriveOAuthConfig,
    code: string,
    codeVerifier: string,
  ) {
    return requestTokens(config, {
      grant_type: 'authorization_code',
      code,
      code_verifier: codeVerifier,
      redirect_uri: config.redirectUri,
    });
  }

  refreshAccessToken(config: GoogleDriveOAuthConfig, refreshToken: string) {
    return requestTokens(config, {
      grant_type: 'refresh_token',
      refresh_token: refreshToken,
    });
  }

  async getAccountId(accessToken: string): Promise<string> {
    const response = await driveRequest('about', accessToken, {
      fields: 'user(permissionId)',
    });
    requireSuccess(response);
    const { user } = await jsonObject(response);
    const id = asObject(user)?.permissionId;
    if (!validId(id)) throw new GoogleDriveProviderError('invalid_response');
    return id;
  }

  generateFolderId(accessToken: string): Promise<string> {
    return this.generateFileId(accessToken);
  }

  async generateFileId(accessToken: string): Promise<string> {
    const response = await driveRequest('files/generateIds', accessToken, {
      count: '1',
      space: 'drive',
      type: 'files',
    });
    requireSuccess(response);
    const { ids } = await jsonObject(response);
    if (!Array.isArray(ids) || ids.length !== 1 || !validId(ids[0])) {
      throw new GoogleDriveProviderError('invalid_response');
    }
    return ids[0];
  }

  async createFolder(accessToken: string, id: string): Promise<void> {
    if (!validId(id)) throw new GoogleDriveProviderError('invalid_response');
    const response = await driveRequest(
      'files',
      accessToken,
      { fields: 'id' },
      { id, name: googleDriveFolderName, mimeType: folderMimeType },
    );
    requireSuccess(response);
    const folder = await jsonObject(response);
    if (folder.id !== id)
      throw new GoogleDriveProviderError('invalid_response');
  }

  async getFolder(
    accessToken: string,
    id: string,
  ): Promise<GoogleDriveFolder | null> {
    const path = filePath(id);
    const response = await driveRequest(path, accessToken, {
      fields: 'id,name,mimeType,trashed,ownedByMe,shared',
    });
    if (response.status === 404) return null;
    requireSuccess(response);
    const folder = await jsonObject(response);
    if (
      folder.id !== id ||
      folder.name !== googleDriveFolderName ||
      folder.mimeType !== folderMimeType ||
      folder.trashed !== false
    ) {
      throw new GoogleDriveProviderError('invalid_response');
    }
    if (
      folder.ownedByMe !== true ||
      (folder.shared !== undefined && folder.shared !== false)
    ) {
      throw new GoogleDriveProviderError('folder_not_private');
    }

    // An owner-only ACL fits on one page. Reject any incomplete or shared result.
    const access = await driveRequest(`${path}/permissions`, accessToken, {
      fields: 'nextPageToken,permissions(type,role)',
    });
    requireSuccess(access);
    const { permissions, nextPageToken } = await jsonObject(access);
    const owner = Array.isArray(permissions) && asObject(permissions[0]);
    if (
      !Array.isArray(permissions) ||
      permissions.length !== 1 ||
      nextPageToken !== undefined ||
      !owner ||
      owner.type !== 'user' ||
      owner.role !== 'owner'
    ) {
      throw new GoogleDriveProviderError('folder_not_private');
    }
    return { id, name: googleDriveFolderName };
  }

  async uploadTaskPhoto(
    accessToken: string,
    folderId: string,
    fileId: string,
    photo: GoogleDrivePhotoUpload,
  ): Promise<GoogleDrivePhotoReference> {
    const path = filePath(fileId);
    const extension = photoExtensions.get(photo.mime);
    if (
      !validId(folderId) ||
      folderId === fileId ||
      !extension ||
      !validPhotoSize(photo.bytes.length) ||
      !validSha256(photo.sha256)
    ) {
      throw new GoogleDriveProviderError('invalid_response');
    }

    let file: Record<string, unknown>;
    try {
      const url = new URL(uploadUrl);
      url.search = new URLSearchParams({
        uploadType: 'multipart',
        fields: photoFields,
      }).toString();
      const metadata = JSON.stringify({
        id: fileId,
        name: `task-photo-${fileId}.${extension}`,
        parents: [folderId],
        mimeType: photo.mime,
        appProperties: { tmsPhotoSha256: photo.sha256 },
      });
      const boundary = `tms-${randomBytes(24).toString('hex')}`;
      const body = new Blob([
        `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${metadata}\r\n`,
        `--${boundary}\r\nContent-Type: ${photo.mime}\r\n\r\n`,
        Uint8Array.from(photo.bytes),
        `\r\n--${boundary}--\r\n`,
      ]);
      const headers = driveHeaders(accessToken);
      headers.set('Content-Type', `multipart/related; boundary=${boundary}`);
      const response = await request(url, { method: 'POST', headers, body });
      requireSuccess(response);
      file = await jsonObject(response);
    } catch (failure) {
      if (!mayHaveSucceeded(failure)) throw failure;
      file = await getPhotoMetadata(accessToken, path);
      if (!file) throw failure;
    }
    verifyUploadedPhoto(file, fileId, folderId, photo);

    if (!(await readPhotoLinkPermission(accessToken, path))) {
      await sharePhotoByLink(accessToken, path);
      // Drive can change the viewer URL when the file is first shared by link.
      file = await getPhotoMetadata(accessToken, path);
      if (!file) throw new GoogleDriveProviderError('invalid_response');
      verifyUploadedPhoto(file, fileId, folderId, photo);
    }
    return { fileId, webViewLink: drivePhotoLink(file.webViewLink) };
  }

  async readTaskPhoto(
    accessToken: string,
    fileId: string,
    { mime, size, sha256 }: GoogleDrivePhotoDownload,
  ): Promise<Buffer> {
    if (
      !photoExtensions.has(mime) ||
      !validPhotoSize(size) ||
      (sha256 !== undefined && !validSha256(sha256))
    )
      throw new GoogleDriveProviderError('invalid_response');
    const response = await driveRequest(filePath(fileId), accessToken, {
      alt: 'media',
    });
    if (response.status === 404)
      throw new GoogleDriveProviderError('not_found');
    requireSuccess(response);
    const contentType = response.headers
      .get('content-type')
      ?.split(';')[0]
      ?.trim()
      .toLowerCase();
    if (response.status !== 200 || !response.body || contentType !== mime) {
      await response.body?.cancel().catch(() => undefined);
      throw new GoogleDriveProviderError('invalid_response');
    }

    const reader = response.body.getReader();
    const bytes = Buffer.alloc(size);
    let written = 0;
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        if (written + value.length > size)
          throw new GoogleDriveProviderError('invalid_response');
        bytes.set(value, written);
        written += value.length;
      }
    } catch (failure) {
      await reader.cancel().catch(() => undefined);
      if (failure instanceof GoogleDriveProviderError) throw failure;
      throw new GoogleDriveProviderError('unavailable');
    } finally {
      reader.releaseLock();
    }
    if (
      written !== size ||
      (sha256 !== undefined &&
        createHash('sha256').update(bytes).digest('hex') !== sha256)
    )
      throw new GoogleDriveProviderError('invalid_response');
    return bytes;
  }
}
