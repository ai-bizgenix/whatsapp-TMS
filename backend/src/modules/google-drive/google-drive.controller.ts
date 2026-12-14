import {
  Controller,
  Get,
  Header,
  Headers,
  HttpCode,
  Post,
  Query,
  Res,
} from '@nestjs/common';
import type { Response } from 'express';
import { googleDriveCallbackPath } from './google-drive-credentials';
import { GoogleDriveService } from './google-drive.service';

const browserCookie = '__Secure-tms-google-drive-oauth';
const browserCookieOptions = {
  httpOnly: true,
  sameSite: 'lax',
  secure: true,
  path: googleDriveCallbackPath,
} as const;

function readBrowserNonce(cookies: string | undefined): string | undefined {
  const prefix = `${browserCookie}=`;
  const matches = cookies
    ?.split(';')
    .map((cookie) => cookie.trim())
    .filter((cookie) => cookie.startsWith(prefix));
  return matches?.length === 1 ? matches[0].slice(prefix.length) : undefined;
}

@Controller('google-drive')
export class GoogleDriveController {
  constructor(private readonly drive: GoogleDriveService) {}

  @Post('connect')
  @HttpCode(200)
  @Header('Cache-Control', 'private, no-store')
  @Header('Referrer-Policy', 'no-referrer')
  async connect(
    @Headers('authorization') authorization: string | undefined,
    @Headers('x-company-id') companyId: string | undefined,
    @Res({ passthrough: true }) response: Pick<Response, 'cookie'>,
  ) {
    const { authorizationUrl, browserNonce, maxAgeMs } = await this.drive.start(
      authorization,
      companyId,
    );
    response.cookie(browserCookie, browserNonce, {
      ...browserCookieOptions,
      maxAge: maxAgeMs,
    });
    return { authorizationUrl };
  }

  @Get('callback')
  @Header('Cache-Control', 'private, no-store')
  @Header('Referrer-Policy', 'no-referrer')
  async callback(
    @Query('state') state: unknown,
    @Query('code') code: unknown,
    @Query('error') error: unknown,
    @Headers('cookie') cookies: string | undefined,
    @Res({ passthrough: true }) response: Pick<Response, 'clearCookie'>,
  ) {
    await this.drive.complete({
      state,
      code,
      error,
      browserNonce: readBrowserNonce(cookies),
    });
    response.clearCookie(browserCookie, browserCookieOptions);
    return { connected: true };
  }
}
