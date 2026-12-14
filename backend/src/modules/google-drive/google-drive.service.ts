import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { CoreService } from '../core/core.service';
import {
  GoogleDriveClient,
  GoogleDriveProviderError,
  googleDriveScope,
  type GoogleDrivePhotoDownload,
  type GoogleDrivePhotoReference,
  type GoogleDrivePhotoUpload,
  type GoogleDriveTokens,
} from './google-drive.client';
import {
  googleDriveSettings,
  openDriveSecret,
  sealDriveSecret,
} from './google-drive-credentials';

const stateLifetimeSeconds = 600;
const opaqueValue = /^[A-Za-z0-9_-]{43}$/;
const connectionColumns =
  'google_account_id, folder_id, folder_ready, refresh_token_ciphertext';

type ConnectionRow = {
  google_account_id: string | null;
  folder_id: string | null;
  folder_ready: boolean;
  refresh_token_ciphertext: string | null;
};

type PendingOAuth = {
  authorization: string;
  companyId: string;
  verifier: string;
};

type Callback = {
  state: unknown;
  code: unknown;
  error: unknown;
  browserNonce: string | undefined;
};

const invalidState = () =>
  new BadRequestException(
    'Google Drive authorization is invalid or has expired.',
  );
const reconnect = () =>
  new ServiceUnavailableException(
    'Reconnect Google Drive as the designated TMS Admin.',
  );
const connectionChanged = () =>
  new ConflictException('The Google Drive connection changed. Start again.');

function stateHash(state: string, browserNonce: string) {
  return createHash('sha256')
    .update(state)
    .update('.')
    .update(browserNonce)
    .digest('hex');
}

@Injectable()
export class GoogleDriveService {
  constructor(
    private readonly core: CoreService,
    private readonly client: GoogleDriveClient,
  ) {}

  private async setupActor(authorization: string, setupUserId: string) {
    const actor = await this.core.actor(authorization);
    this.core.requireOwner(actor);
    if (actor.id !== setupUserId) throw new ForbiddenException();
    return actor;
  }

  async start(
    authorization: string | undefined,
    companyId: string | undefined,
  ) {
    if (!authorization) throw new UnauthorizedException();
    const settings = googleDriveSettings();
    const actor = await this.setupActor(authorization, settings.setupUserId);
    const state = randomBytes(32).toString('base64url');
    const browserNonce = randomBytes(32).toString('base64url');
    const verifier = randomBytes(32).toString('base64url');

    await this.core.scoped(actor, companyId, true, async (manager, scope) => {
      const session: PendingOAuth = {
        authorization,
        companyId: scope.companyId,
        verifier,
      };
      const [pending]: { id: boolean }[] = await manager.query(
        `WITH started AS (
           UPDATE public.google_drive_connection
           SET oauth_attempt_id = $1, oauth_state_hash = $2,
               oauth_session_ciphertext = $3,
               oauth_state_expires_at = clock_timestamp() + $4::integer * interval '1 second'
           WHERE id
           RETURNING id
         ) SELECT id FROM started`,
        [
          randomUUID(),
          stateHash(state, browserNonce),
          sealDriveSecret(
            settings.encryptionKey,
            'oauth-session',
            JSON.stringify(session),
          ),
          stateLifetimeSeconds,
        ],
      );
      if (!pending) throw reconnect();
    });

    const url = new URL('https://accounts.google.com/o/oauth2/v2/auth');
    url.search = new URLSearchParams({
      client_id: settings.clientId,
      redirect_uri: settings.redirectUri,
      response_type: 'code',
      scope: googleDriveScope,
      access_type: 'offline',
      prompt: 'consent',
      state,
      code_challenge: createHash('sha256').update(verifier).digest('base64url'),
      code_challenge_method: 'S256',
    }).toString();
    return {
      authorizationUrl: url.href,
      browserNonce,
      maxAgeMs: stateLifetimeSeconds * 1000,
    };
  }

  async complete({
    state,
    code,
    error,
    browserNonce,
  }: Callback): Promise<void> {
    if (
      typeof state !== 'string' ||
      !opaqueValue.test(state) ||
      !browserNonce ||
      !opaqueValue.test(browserNonce)
    )
      throw invalidState();
    const hasCode =
      typeof code === 'string' && /^[\x21-\x7e]{1,4096}$/.test(code);
    const hasError = typeof error === 'string' && /^[a-z_]{1,100}$/.test(error);
    if (!(hasCode && error === undefined) && !(hasError && code === undefined))
      throw invalidState();

    const settings = googleDriveSettings();
    const db = await this.core.db();
    const [pending]: {
      oauth_attempt_id: string;
      oauth_session_ciphertext: string;
    }[] = await db.query(
      `WITH pending AS (
           SELECT oauth_attempt_id, oauth_session_ciphertext
           FROM public.google_drive_connection
           WHERE id AND oauth_state_hash = $1 AND oauth_state_expires_at > clock_timestamp()
           FOR UPDATE
         ), consumed AS (
           UPDATE public.google_drive_connection c
           SET oauth_state_hash = NULL, oauth_session_ciphertext = NULL, oauth_state_expires_at = NULL
           FROM pending
           WHERE c.id AND c.oauth_attempt_id = pending.oauth_attempt_id
           RETURNING pending.oauth_attempt_id, pending.oauth_session_ciphertext
         ) SELECT * FROM consumed`,
      [stateHash(state, browserNonce)],
    );
    if (!pending) throw invalidState();

    const session: PendingOAuth = JSON.parse(
      openDriveSecret(
        settings.encryptionKey,
        'oauth-session',
        pending.oauth_session_ciphertext,
      ),
    );
    const actor = await this.setupActor(
      session.authorization,
      settings.setupUserId,
    );
    await this.core.scoped(
      actor,
      session.companyId,
      true,
      async () => undefined,
    );
    if (!hasCode)
      throw new BadRequestException('Google Drive authorization was declined.');

    try {
      const tokens = await this.client.exchangeCode(
        settings,
        code,
        session.verifier,
      );
      if (!tokens.refreshToken) throw reconnect();
      const accountId = await this.client.getAccountId(tokens.accessToken);
      const refreshedActor = await this.setupActor(
        session.authorization,
        settings.setupUserId,
      );
      const connection = await this.core.scoped(
        refreshedActor,
        session.companyId,
        true,
        async (manager) => {
          const [row]: ConnectionRow[] = await manager.query(
            `WITH connected AS (
             UPDATE public.google_drive_connection
             SET google_account_id = $2, refresh_token_ciphertext = $3
             WHERE id AND oauth_attempt_id = $1
               AND (google_account_id IS NULL OR google_account_id = $2)
             RETURNING ${connectionColumns}
           ) SELECT * FROM connected`,
            [
              pending.oauth_attempt_id,
              accountId,
              sealDriveSecret(
                settings.encryptionKey,
                'refresh-token',
                tokens.refreshToken,
              ),
            ],
          );
          if (!row)
            throw new ConflictException(
              'Start the connection again using the original Google account.',
            );
          return row;
        },
      );
      await this.ensureFolder(connection, tokens.accessToken);
    } catch (failure) {
      this.handleProviderFailure(failure);
    }
  }

  /** Internal credential accessor. Callers authorize their TMS operation before using it. */
  async getStorageContext(): Promise<{
    accessToken: string;
    folderId: string;
  }> {
    const settings = googleDriveSettings();
    const connection = await this.readConnection();
    const ciphertext = connection.refresh_token_ciphertext;
    if (!ciphertext) throw reconnect();
    const db = await this.core.db();
    const refreshToken = openDriveSecret(
      settings.encryptionKey,
      'refresh-token',
      ciphertext,
    );
    const accountId = connection.google_account_id;

    try {
      let tokens: GoogleDriveTokens;
      try {
        tokens = await this.client.refreshAccessToken(settings, refreshToken);
      } catch (failure) {
        if (
          failure instanceof GoogleDriveProviderError &&
          failure.kind === 'invalid_grant'
        ) {
          await db.query(
            'UPDATE public.google_drive_connection SET refresh_token_ciphertext = NULL WHERE id AND refresh_token_ciphertext = $1',
            [ciphertext],
          );
          throw reconnect();
        }
        throw failure;
      }

      if (tokens.refreshToken && tokens.refreshToken !== refreshToken) {
        const [rotated]: { id: boolean }[] = await db.query(
          `WITH rotated AS (
             UPDATE public.google_drive_connection SET refresh_token_ciphertext = $2
             WHERE id AND refresh_token_ciphertext = $1 AND google_account_id = $3
             RETURNING id
           ) SELECT id FROM rotated`,
          [
            ciphertext,
            sealDriveSecret(
              settings.encryptionKey,
              'refresh-token',
              tokens.refreshToken,
            ),
            accountId,
          ],
        );
        if (!rotated) throw connectionChanged();
      }

      const folderId = await this.ensureFolder(connection, tokens.accessToken);
      return { accessToken: tokens.accessToken, folderId };
    } catch (failure) {
      this.handleProviderFailure(failure);
    }
  }

  async reservePhotoFileId(): Promise<string> {
    const { accessToken } = await this.getStorageContext();
    try {
      return await this.client.generateFileId(accessToken);
    } catch (failure) {
      this.handleProviderFailure(failure);
    }
  }

  async uploadTaskPhoto(
    fileId: string,
    photo: GoogleDrivePhotoUpload,
  ): Promise<GoogleDrivePhotoReference> {
    const { accessToken, folderId } = await this.getStorageContext();
    try {
      return await this.client.uploadTaskPhoto(
        accessToken,
        folderId,
        fileId,
        photo,
      );
    } catch (failure) {
      this.handleProviderFailure(failure);
    }
  }

  async readTaskPhoto(
    fileId: string,
    photo: GoogleDrivePhotoDownload,
  ): Promise<Buffer> {
    const { accessToken, folderId } = await this.getStorageContext();
    if (fileId === folderId) throw new NotFoundException('Photo not found.');
    try {
      return await this.client.readTaskPhoto(accessToken, fileId, photo);
    } catch (failure) {
      if (
        failure instanceof GoogleDriveProviderError &&
        failure.kind === 'not_found'
      )
        throw new NotFoundException('Photo not found.');
      this.handleProviderFailure(failure);
    }
  }

  private async readConnection(): Promise<ConnectionRow> {
    const db = await this.core.db();
    const [connection]: ConnectionRow[] = await db.query(
      `SELECT ${connectionColumns} FROM public.google_drive_connection WHERE id`,
    );
    if (!connection?.google_account_id || !connection.refresh_token_ciphertext)
      throw reconnect();
    return connection;
  }

  private async ensureFolder(
    connection: ConnectionRow,
    accessToken: string,
  ): Promise<string> {
    const db = await this.core.db();
    const accountId = connection.google_account_id;
    if (!connection.folder_id) {
      const candidate = await this.client.generateFolderId(accessToken);
      const [reserved]: ConnectionRow[] = await db.query(
        `WITH reserved AS (
           UPDATE public.google_drive_connection SET folder_id = $1
           WHERE id AND folder_id IS NULL AND google_account_id = $2 AND refresh_token_ciphertext IS NOT NULL
           RETURNING ${connectionColumns}
         ) SELECT * FROM reserved`,
        [candidate, accountId],
      );
      connection = reserved ?? (await this.readConnection());
      if (connection.google_account_id !== accountId || !connection.folder_id)
        throw connectionChanged();
    }

    const folderId = connection.folder_id;
    const existing = await this.client.getFolder(accessToken, folderId);
    if (!existing && connection.folder_ready)
      throw new ServiceUnavailableException(
        'Restore access to the configured Google Drive folder.',
      );
    if (!existing) {
      try {
        await this.client.createFolder(accessToken, folderId);
      } catch (failure) {
        if (
          !(failure instanceof GoogleDriveProviderError) ||
          failure.kind !== 'conflict'
        )
          throw failure;
      }
      if (!(await this.client.getFolder(accessToken, folderId)))
        throw new ServiceUnavailableException(
          'Google Drive folder setup is incomplete. Retry the connection.',
        );
    }

    if (!connection.folder_ready) {
      const [ready]: { id: boolean }[] = await db.query(
        `WITH ready AS (
           UPDATE public.google_drive_connection SET folder_ready = TRUE
           WHERE id AND folder_id = $1 AND google_account_id = $2 AND refresh_token_ciphertext IS NOT NULL
           RETURNING id
         ) SELECT id FROM ready`,
        [folderId, accountId],
      );
      if (!ready) throw connectionChanged();
    }
    return folderId;
  }

  private handleProviderFailure(failure: unknown): never {
    if (!(failure instanceof GoogleDriveProviderError)) throw failure;
    if (failure.kind === 'invalid_grant' || failure.kind === 'unauthorized')
      throw reconnect();
    if (failure.kind === 'folder_not_private')
      throw new ServiceUnavailableException(
        'The TMS Task Photos folder must be private.',
      );
    throw new ServiceUnavailableException(
      'Google Drive is unavailable. Retry the operation.',
    );
  }
}
