import { Injectable } from '@nestjs/common';
import { CoreService } from '../core/core.service';

@Injectable()
export class AuthService {
  constructor(private readonly core: CoreService) {}

  getSession(authorization?: string, company?: string) {
    return this.core.getSession(authorization, company);
  }

  login(email: unknown, password: unknown) {
    return this.core.login(email, password);
  }

  logout(authorization?: string) {
    return this.core.logout(authorization);
  }

  changePassword(
    authorization: string,
    body: { currentPassword?: unknown; newPassword?: unknown },
  ) {
    return this.core.changePassword(authorization, body);
  }
}
