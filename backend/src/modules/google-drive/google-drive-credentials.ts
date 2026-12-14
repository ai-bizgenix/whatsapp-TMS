import { ServiceUnavailableException } from '@nestjs/common';
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { id } from '../core/core.service';
import type { GoogleDriveOAuthConfig } from './google-drive.client';

export const googleDriveCallbackPath = '/api/google-drive/callback';

type Settings = GoogleDriveOAuthConfig & {
  setupUserId: string;
  encryptionKey: Buffer;
};

export function googleDriveSettings(): Settings {
  try {
    const clientId = process.env.GOOGLE_DRIVE_CLIENT_ID?.trim();
    const clientSecret = process.env.GOOGLE_DRIVE_CLIENT_SECRET?.trim();
    const redirectUri = process.env.GOOGLE_DRIVE_REDIRECT_URI?.trim();
    const encodedKey =
      process.env.GOOGLE_DRIVE_TOKEN_ENCRYPTION_KEY?.trim() ?? '';
    const encryptionKey = Buffer.from(encodedKey, 'base64');
    const setupUserId = id(process.env.GOOGLE_DRIVE_SETUP_USER_ID?.trim());
    if (
      !clientId ||
      !clientSecret ||
      !redirectUri ||
      encryptionKey.length !== 32 ||
      encryptionKey.toString('base64') !== encodedKey
    )
      throw new Error();

    const redirect = new URL(redirectUri);
    if (
      redirect.protocol !== 'https:' ||
      redirect.pathname !== googleDriveCallbackPath ||
      redirect.href !== redirectUri ||
      redirect.username ||
      redirect.password ||
      redirect.search ||
      redirect.hash
    )
      throw new Error();

    return { clientId, clientSecret, redirectUri, encryptionKey, setupUserId };
  } catch {
    throw new ServiceUnavailableException('Google Drive is not configured.');
  }
}

type SecretPurpose = 'refresh-token' | 'oauth-session';

export function sealDriveSecret(
  key: Buffer,
  purpose: SecretPurpose,
  secret: string,
): string {
  const nonce = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, nonce);
  cipher.setAAD(Buffer.from(`tms:google-drive:v1:${purpose}`));
  const ciphertext = Buffer.concat([
    cipher.update(secret, 'utf8'),
    cipher.final(),
  ]);
  return ['v1', nonce, ciphertext, cipher.getAuthTag()]
    .map((part) =>
      typeof part === 'string' ? part : part.toString('base64url'),
    )
    .join('.');
}

export function openDriveSecret(
  key: Buffer,
  purpose: SecretPurpose,
  sealed: string,
): string {
  try {
    const [version, ...parts] = sealed.split('.');
    if (version !== 'v1' || parts.length !== 3) throw new Error();
    const [nonce, ciphertext, tag] = parts.map((part) => {
      const bytes = Buffer.from(part, 'base64url');
      if (bytes.toString('base64url') !== part) throw new Error();
      return bytes;
    });
    if (nonce.length !== 12 || tag.length !== 16 || !ciphertext.length)
      throw new Error();

    const decipher = createDecipheriv('aes-256-gcm', key, nonce);
    decipher.setAAD(Buffer.from(`tms:google-drive:v1:${purpose}`));
    decipher.setAuthTag(tag);
    return Buffer.concat([
      decipher.update(ciphertext),
      decipher.final(),
    ]).toString('utf8');
  } catch {
    throw new ServiceUnavailableException(
      'Google Drive credentials are unavailable.',
    );
  }
}
