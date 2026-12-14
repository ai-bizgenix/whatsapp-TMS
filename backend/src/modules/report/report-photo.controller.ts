import {
  Body,
  Controller,
  Get,
  Header,
  Headers,
  HttpCode,
  Param,
  Post,
  Res,
  UnauthorizedException,
} from '@nestjs/common';
import type { Response } from 'express';
import { CoreService, id } from '../core/core.service';
import { TaskService } from '../task/task.service';

type PhotoParams = { companyId: string; taskId: string; updateId: string };
type ViewerResponse = Pick<Response, 'status' | 'type'>;
const photoRoute = 'reports/photos';
const photoParams = ':companyId/:taskId/:updateId';
const photoPolicy =
  "default-src 'none'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'";

function validatedPhoto({
  companyId,
  taskId,
  updateId,
}: PhotoParams): PhotoParams {
  return {
    companyId: id(companyId),
    taskId: id(taskId),
    updateId: id(updateId),
  };
}

export function reportPhotoUrl(
  publicOrigin: URL,
  companyId: string,
  taskId: string,
  updateId: string,
) {
  const photo = validatedPhoto({ companyId, taskId, updateId });
  return new URL(
    `/api/${photoRoute}/${photo.companyId}/${photo.taskId}/${photo.updateId}`,
    publicOrigin,
  ).href;
}

function signInForm(response: ViewerResponse, invalidCredentials = false) {
  response.type('html');
  if (invalidCredentials) response.status(401);
  return `<!doctype html>
<html lang="en">
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>View report photo | TMS</title>
<main>
  <h1>View report photo</h1>
  <p>Sign in with your TMS Admin account to open this photo.</p>
  ${invalidCredentials ? '<p role="alert">Invalid email or password.</p>' : ''}
  <form method="post">
    <p><label>Email <input name="email" type="email" autocomplete="username" maxlength="254" required></label></p>
    <p><label>Password <input name="password" type="password" autocomplete="current-password" required></label></p>
    <button type="submit">View photo</button>
  </form>
</main>
</html>`;
}

@Controller(photoRoute)
export class ReportPhotoController {
  constructor(
    private readonly core: CoreService,
    private readonly tasks: TaskService,
  ) {}

  @Get(photoParams)
  @Header('Cache-Control', 'private, no-store')
  @Header('X-Content-Type-Options', 'nosniff')
  @Header('Content-Security-Policy', photoPolicy)
  @Header('Referrer-Policy', 'no-referrer')
  view(
    @Param() params: PhotoParams,
    @Headers('authorization') authorization: string | undefined,
    @Res({ passthrough: true }) response: ViewerResponse,
  ) {
    const photo = validatedPhoto(params);
    return authorization
      ? this.authorizedPhoto(photo, authorization)
      : signInForm(response);
  }

  @Post(photoParams)
  @HttpCode(200)
  @Header('Cache-Control', 'private, no-store')
  @Header('X-Content-Type-Options', 'nosniff')
  @Header('Content-Security-Policy', photoPolicy)
  @Header('Referrer-Policy', 'no-referrer')
  async signIn(
    @Param() params: PhotoParams,
    @Body() body: { email?: unknown; password?: unknown } | undefined,
    @Res({ passthrough: true }) response: ViewerResponse,
  ) {
    const photo = validatedPhoto(params);
    try {
      const login = await this.core.login(body?.email, body?.password);
      return await this.authorizedPhoto(
        photo,
        'Bearer ' + login.data.access_token,
      );
    } catch (error) {
      if (error instanceof UnauthorizedException) {
        return signInForm(response, true);
      }
      throw error;
    }
  }

  private async authorizedPhoto(photo: PhotoParams, authorization: string) {
    this.core.requireOwner(await this.core.actor(authorization));
    return this.tasks.historyPhoto(
      authorization,
      photo.companyId,
      photo.taskId,
      photo.updateId,
    );
  }
}
