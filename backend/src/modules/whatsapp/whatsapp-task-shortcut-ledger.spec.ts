import { DataSource } from 'typeorm';
import type { SendResult } from './meta-whatsapp.client';
import {
  claimShortcutReply,
  finishShortcutReply,
  linkShortcutTask,
} from './whatsapp-task-shortcut-ledger';

const event = {
  channel: 'fixture-channel',
  number: '+11111111111',
  messageId: 'fixture-message',
  timestamp: 100,
};
const delivery = { companyId: 'fixture-company', id: 'fixture-reply' };

function postgresFixture() {
  const query = jest.fn<
    Promise<{ command: string; rows: unknown[]; rowCount: number }>,
    [string, unknown[]]
  >();
  // Stub the underlying pg client, retaining TypeORM's real QueryRunner and EntityManager.
  const runner = new DataSource({ type: 'postgres' }).createQueryRunner();
  jest.spyOn(runner, 'connect').mockResolvedValue({ query });
  return { query, manager: runner.manager };
}

describe('shortcut ledger PostgreSQL update results', () => {
  it('returns the returned rows and affected count as a tuple', async () => {
    const { query, manager } = postgresFixture();
    const row = { id: delivery.id };
    query.mockResolvedValueOnce({
      command: 'UPDATE',
      rows: [row],
      rowCount: 1,
    });

    await expect(
      manager.query(
        'UPDATE public.whatsapp_messages SET state = $2 WHERE id = $1 RETURNING id',
        [delivery.id, 'FAILED'],
      ),
    ).resolves.toEqual([[row], 1]);
  });

  it('claims the queued reply and returns its persisted payload and lease token', async () => {
    const { query, manager } = postgresFixture();
    const content = { payload: { text: 'Fixture reply' }, notAfter: 200 };
    query
      .mockResolvedValueOnce({ command: 'UPDATE', rows: [], rowCount: 0 })
      .mockResolvedValueOnce({
        command: 'UPDATE',
        rows: [{ content }],
        rowCount: 1,
      });

    await expect(claimShortcutReply(manager, event, delivery)).resolves.toEqual(
      {
        ...content,
        token: expect.any(String),
      },
    );
    expect(query).toHaveBeenNthCalledWith(
      1,
      expect.stringContaining(
        "state = 'SENDING' AND lease_until <= clock_timestamp()",
      ),
      expect.any(Array),
    );
    expect(query).toHaveBeenNthCalledWith(
      2,
      expect.stringContaining("state = 'QUEUED' RETURNING content"),
      expect.arrayContaining([delivery.companyId, delivery.id, event.channel]),
    );
  });

  it('gives no lease when the claim affects zero rows', async () => {
    const { query, manager } = postgresFixture();
    query.mockResolvedValue({ command: 'UPDATE', rows: [], rowCount: 0 });

    await expect(
      claimShortcutReply(manager, event, delivery),
    ).resolves.toBeUndefined();
  });

  it('links a task once and throws if a second update affects zero rows', async () => {
    const { query, manager } = postgresFixture();
    const commandId = 'fixture-command';
    const taskId = 'fixture-task';
    query
      .mockResolvedValueOnce({
        command: 'UPDATE',
        rows: [{ id: commandId }],
        rowCount: 1,
      })
      .mockResolvedValueOnce({ command: 'UPDATE', rows: [], rowCount: 0 });

    await expect(
      linkShortcutTask(manager, delivery.companyId, commandId, taskId),
    ).resolves.toBeUndefined();
    await expect(
      linkShortcutTask(manager, delivery.companyId, commandId, taskId),
    ).rejects.toThrow('Shortcut event could not be linked to its task.');
    expect(query).toHaveBeenCalledWith(
      expect.stringContaining(
        "direction = 'INBOUND' AND task_id IS NULL RETURNING id",
      ),
      [delivery.companyId, commandId, taskId],
    );
  });

  const sendResults: [SendResult, string | null, string | null][] = [
    [
      { state: 'SUBMITTED', messageId: 'fixture-provider-reply' },
      'fixture-provider-reply',
      null,
    ],
    [{ state: 'FAILED', code: 'FIXTURE_REJECTED' }, null, 'FIXTURE_REJECTED'],
    [
      { state: 'UNCERTAIN', code: 'FIXTURE_TRANSPORT_UNKNOWN' },
      null,
      'FIXTURE_TRANSPORT_UNKNOWN',
    ],
  ];

  it.each(sendResults)(
    'records the send result %j against the held lease',
    async (result, providerId, errorCode) => {
      const { query, manager } = postgresFixture();
      query.mockResolvedValueOnce({ command: 'UPDATE', rows: [], rowCount: 1 });
      const token = 'fixture-lease';

      await finishShortcutReply(manager, delivery, token, result);

      expect(query).toHaveBeenCalledWith(
        expect.stringContaining("lease_token = $3 AND state = 'SENDING'"),
        [
          delivery.companyId,
          delivery.id,
          token,
          result.state,
          providerId,
          errorCode,
        ],
      );
    },
  );
});
