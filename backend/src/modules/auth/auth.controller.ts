import {
  Body,
  Controller,
  Get,
  Header,
  Headers,
  HttpCode,
  Post,
} from '@nestjs/common';
import { AuthService } from './auth.service';

@Controller('auth')
export class AuthController {
  constructor(private readonly authService: AuthService) {}

  @Get('session')
  @Header('Cache-Control', 'no-store')
  getSession(
    @Headers('authorization') authorization?: string,
    @Headers('x-company-id') company?: string,
  ) {
    return this.authService.getSession(authorization, company);
  }

  @Post('login')
  @Header('Cache-Control', 'no-store')
  login(@Body() body: { email?: unknown; password?: unknown }) {
    return this.authService.login(body?.email, body?.password);
  }

  @Post('logout')
  @HttpCode(204)
  @Header('Cache-Control', 'no-store')
  logout(@Headers('authorization') authorization?: string) {
    return this.authService.logout(authorization);
  }

  @Post('change-password')
  @Header('Cache-Control', 'no-store')
  changePassword(
    @Headers('authorization') authorization: string,
    @Body() body: { currentPassword?: unknown; newPassword?: unknown },
  ) {
    return this.authService.changePassword(authorization, body);
  }
}
