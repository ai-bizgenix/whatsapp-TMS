import { ServiceUnavailableException } from '@nestjs/common';
import { CoreService } from './core.service';

jest.mock('../../database/data-source', () => ({
  ensureDataSourceInitialized: jest.fn(),
}));

describe('database readiness', () => {
  const core = new CoreService();
  const query = jest.fn();
  jest.spyOn(core, 'db').mockResolvedValue({ query, transaction: jest.fn() });

  beforeEach(() => {
    query.mockReset();
  });

  it('checks access to the authentication tables without reading any rows', async () => {
    query.mockResolvedValue([]);

    await expect(core.getHealth()).resolves.toEqual({ status: 'ok' });
    expect(query).toHaveBeenCalledTimes(1);
    expect(query).toHaveBeenCalledWith(
      expect.stringMatching(
        /FROM public\.users u CROSS JOIN public\.revoked_web_sessions r\s+LIMIT 0/,
      ),
    );
  });

  it('returns 503 when the authentication schema is unavailable', async () => {
    query.mockRejectedValue(new Error('Missing relation'));

    await expect(core.getHealth()).rejects.toBeInstanceOf(
      ServiceUnavailableException,
    );
  });
});
