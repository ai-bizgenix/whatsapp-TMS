import {
  BadRequestException,
  ForbiddenException,
  NotFoundException,
  StreamableFile,
  UnauthorizedException,
} from '@nestjs/common';
import { CoreService } from '../core/core.service';
import type { TaskService } from '../task/task.service';
import {
  ReportPhotoController,
  reportPhotoUrl,
} from './report-photo.controller';

jest.mock('../../database/data-source', () => ({
  ensureDataSourceInitialized: jest.fn(),
}));

const photo = {
  companyId: '00000000-0000-4000-8000-000000000001',
  taskId: '00000000-0000-4000-8000-000000000002',
  updateId: '00000000-0000-4000-8000-000000000003',
};

function fixture() {
  const core = new CoreService();
  const actor = {
    id: '00000000-0000-4000-8000-000000000004',
    email: 'admin@example.test',
    display_name: 'Admin',
    auth_version: 1,
  };
  const authenticate = jest
    .spyOn(core, 'actor')
    .mockResolvedValue({ ...actor, role: 'ADMIN' });
  const login = jest.spyOn(core, 'login').mockResolvedValue({
    message: 'Login successful',
    data: {
      id: actor.id,
      name: actor.display_name,
      email: actor.email,
      roles: ['ADMIN'],
      access_token: 'viewer-token',
    },
  });
  const image = new StreamableFile(Buffer.from('photo'), { type: 'image/png' });
  const historyPhoto = jest.fn().mockResolvedValue(image);
  const response = { status: jest.fn(), type: jest.fn() };
  const controller = new ReportPhotoController(core, {
    historyPhoto,
  } as unknown as TaskService);
  return {
    authenticate,
    controller,
    actor,
    login,
    image,
    historyPhoto,
    response,
  };
}

describe('Daily Task Report photo viewer', () => {
  it('uses an absolute viewer URL with the photo identifiers and no credentials', () => {
    expect(
      reportPhotoUrl(
        new URL('https://tms.example.test'),
        photo.companyId,
        photo.taskId,
        photo.updateId,
      ),
    ).toBe(
      `https://tms.example.test/api/reports/photos/${photo.companyId}/${photo.taskId}/${photo.updateId}`,
    );
    expect(() =>
      reportPhotoUrl(
        new URL('https://tms.example.test'),
        photo.companyId,
        '../private',
        photo.updateId,
      ),
    ).toThrow(BadRequestException);
  });

  it('shows a sign-in form without requesting any image or task information', () => {
    const { controller, authenticate, historyPhoto, response } = fixture();

    const result = controller.view(photo, undefined, response);

    expect(result).toContain('<form method="post">');
    expect(result).toContain('type="password"');
    expect(response.type).toHaveBeenCalledWith('html');
    expect(authenticate).not.toHaveBeenCalled();
    expect(historyPhoto).not.toHaveBeenCalled();
  });

  it('logs in and passes the email and scoped bearer token to existing services', async () => {
    const { controller, login, image, authenticate, historyPhoto, response } =
      fixture();

    await expect(
      controller.signIn(
        photo,
        { email: 'admin@example.test', password: 'fixture-password' },
        response,
      ),
    ).resolves.toBe(image);

    expect(login).toHaveBeenCalledWith(
      'admin@example.test',
      'fixture-password',
    );
    expect(authenticate).toHaveBeenCalledWith('Bearer viewer-token');
    expect(historyPhoto).toHaveBeenCalledWith(
      'Bearer viewer-token',
      photo.companyId,
      photo.taskId,
      photo.updateId,
    );
    expect(response.type).not.toHaveBeenCalled();
  });

  it('returns a sign-in error without echoing credentials or reading the photo', async () => {
    const { controller, login, historyPhoto, response } = fixture();
    login.mockRejectedValue(new UnauthorizedException('Sensitive detail'));

    const html = await controller.signIn(
      photo,
      { email: 'private@example.test', password: 'private-password' },
      response,
    );

    expect(html).toContain('Invalid email or password.');
    expect(html).not.toContain('private');
    expect(html).not.toContain('Sensitive detail');
    expect(response.status).toHaveBeenCalledWith(401);
    expect(historyPhoto).not.toHaveBeenCalled();
  });

  it('rejects unauthenticated and non-Admin bearer requests', async () => {
    const { controller, authenticate, actor, historyPhoto, response } =
      fixture();
    authenticate
      .mockRejectedValueOnce(new UnauthorizedException())
      .mockResolvedValueOnce({ ...actor, role: 'SUPERVISOR' });

    await expect(
      controller.view(photo, 'Bearer invalid', response),
    ).rejects.toThrow(UnauthorizedException);
    await expect(
      controller.view(photo, 'Bearer supervisor', response),
    ).rejects.toThrow(ForbiddenException);
    expect(historyPhoto).not.toHaveBeenCalled();
  });

  it('preserves the task photo membership and task-to-update visibility checks', async () => {
    const { controller, historyPhoto, response } = fixture();
    historyPhoto
      .mockRejectedValueOnce(new ForbiddenException())
      .mockRejectedValueOnce(new NotFoundException());

    await expect(
      controller.view(photo, 'Bearer admin', response),
    ).rejects.toThrow(ForbiddenException);
    await expect(
      controller.view(photo, 'Bearer admin', response),
    ).rejects.toThrow(NotFoundException);
    expect(historyPhoto).toHaveBeenCalledWith(
      'Bearer admin',
      photo.companyId,
      photo.taskId,
      photo.updateId,
    );
  });
});
