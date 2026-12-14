import { DataSource } from 'typeorm';
import type { SendResult } from './meta-whatsapp.client';
import {
  beginReportDocumentSend,
  claimReportDelivery,
  finishReportDelivery,
  recordReportMedia,
  type ReportDeliveryClaim,
  type ReportDeliveryScope,
} from './whatsapp-report-ledger';

const event = {
  channel: 'fixture-channel',
  messageId: 'fixture-message',
  number: '+11111111111',
  timestamp: Date.parse('2026-12-07T18:29:59Z'),
};
const scope: ReportDeliveryScope = {
  companyId: 'fixture-company',
  ownerUserId: 'fixture-owner',
  authVersion: 4,
  code: 'PSA',
  shopId: 'fixture-shop',
};
const requestId = 'fixture-inbound';
const frozenDate = '2026-12-07';
const delivery: ReportDeliveryClaim = {
  id: 'fixture-outbound',
  companyId: scope.companyId,
  token: 'fixture-token',
  reportDate: frozenDate,
};

function postgresFixture() {
  const query = jest.fn<
    Promise<{ command: string; rows: unknown[]; rowCount: number }>,
    [string, unknown[]]
  >();
  // Keep the installed driver's real UPDATE result mapping without connecting to Postgres.
  const runner = new DataSource({ type: 'postgres' }).createQueryRunner();
  jest.spyOn(runner, 'connect').mockResolvedValue({ query });
  const respond = (command: string, rows: unknown[] = []) => {
    query.mockResolvedValueOnce({ command, rows, rowCount: rows.length });
  };
  return { manager: runner.manager, query, respond };
}

describe('WhatsApp report ledger', () => {
  it('reserves one signed inbound event and one related reply at the frozen report date', async () => {
    const { manager, query, respond } = postgresFixture();
    respond('INSERT', [{ id: requestId }]);
    respond('INSERT');
    respond('UPDATE');
    respond('UPDATE', [{ id: delivery.id, reportDate: frozenDate }]);

    await expect(
      claimReportDelivery(manager, event, scope, frozenDate),
    ).resolves.toEqual({ ...delivery, token: expect.any(String) });

    expect(query).toHaveBeenNthCalledWith(
      1,
      expect.stringContaining(
        "ON CONFLICT (provider_channel_id, inbound_event_key) WHERE direction = 'INBOUND' DO NOTHING",
      ),
      expect.arrayContaining([
        event.channel,
        event.messageId,
        event.number,
        scope.ownerUserId,
        new Date(event.timestamp),
      ]),
    );
    expect(query).toHaveBeenNthCalledWith(
      2,
      expect.stringContaining("'OUTBOUND', 'REPLY', 'QUEUED'"),
      [
        scope.companyId,
        event.channel,
        'daily-task-report:' + requestId,
        event.number,
        scope.ownerUserId,
        requestId,
        JSON.stringify({
          purpose: 'daily-task-report',
          code: 'PSA',
          shopId: scope.shopId,
          authVersion: scope.authVersion,
          reportDate: frozenDate,
        }),
      ],
    );
    expect(query).toHaveBeenNthCalledWith(
      4,
      expect.stringContaining("RETURNING id, content->>'reportDate'"),
      expect.arrayContaining([scope.companyId, scope.ownerUserId, requestId]),
    );
  });

  it('reclaims an expired pre-send lease with the stored date after midnight', async () => {
    const { manager, query, respond } = postgresFixture();
    respond('INSERT');
    respond('SELECT', [{ id: requestId }]);
    respond('UPDATE');
    respond('UPDATE', [{ id: delivery.id, reportDate: frozenDate }]);

    const claim = await claimReportDelivery(
      manager,
      event,
      scope,
      '2026-12-08',
    );

    expect(claim?.reportDate).toBe(frozenDate);
    expect(query).toHaveBeenNthCalledWith(
      2,
      expect.stringContaining('company_id = $3 AND owner_user_id = $4'),
      [
        event.channel,
        event.messageId,
        scope.companyId,
        scope.ownerUserId,
        event.number,
        new Date(event.timestamp),
        JSON.stringify({
          purpose: 'daily-task-report',
          code: 'PSA',
          shopId: scope.shopId,
          authVersion: scope.authVersion,
        }),
      ],
    );
    expect(query).toHaveBeenNthCalledWith(
      3,
      expect.stringContaining("AND content->>'stage' = 'SENDING_DOCUMENT'"),
      expect.any(Array),
    );
    expect(query).toHaveBeenNthCalledWith(
      4,
      expect.stringContaining(
        "content->>'stage' IN ('PREPARING', 'MEDIA_UPLOADED')",
      ),
      expect.any(Array),
    );
  });

  it('cannot reuse a reservation from a different report scope or account', async () => {
    const { manager, query, respond } = postgresFixture();
    respond('INSERT');
    respond('SELECT');

    await expect(
      claimReportDelivery(manager, event, scope, frozenDate),
    ).resolves.toBeUndefined();
    expect(query).toHaveBeenCalledTimes(2);
  });

  it('returns no claim when a duplicate event cannot acquire the outbound lease', async () => {
    const { manager, query, respond } = postgresFixture();
    respond('INSERT');
    respond('SELECT', [{ id: requestId }]);
    respond('UPDATE', [{ id: delivery.id }]);
    respond('UPDATE');

    await expect(
      claimReportDelivery(manager, event, scope, frozenDate),
    ).resolves.toBeUndefined();
    expect(query).toHaveBeenNthCalledWith(
      3,
      expect.stringContaining("SET state = 'UNCERTAIN'"),
      expect.any(Array),
    );
  });

  it('stores media metadata first and starts the document with the same unexpired lease', async () => {
    const { manager, query, respond } = postgresFixture();
    respond('UPDATE', [{ id: delivery.id }]);
    respond('UPDATE', [{ id: delivery.id }]);

    await expect(
      recordReportMedia(manager, delivery, 'fixture-media'),
    ).resolves.toBe(true);
    await expect(beginReportDocumentSend(manager, delivery)).resolves.toBe(
      true,
    );
    expect(query).toHaveBeenNthCalledWith(
      1,
      expect.stringMatching(
        /'MEDIA_UPLOADED'[\s\S]+lease_token = \$3[\s\S]+lease_until > clock_timestamp\(\)[\s\S]+'PREPARING'/,
      ),
      [scope.companyId, delivery.id, delivery.token, 'fixture-media'],
    );
    expect(query.mock.calls[0][0]).not.toContain('provider_message_id');
    expect(query).toHaveBeenNthCalledWith(
      2,
      expect.stringMatching(
        /'SENDING_DOCUMENT'[\s\S]+lease_token = \$3[\s\S]+lease_until > clock_timestamp\(\)[\s\S]+'MEDIA_UPLOADED'/,
      ),
      [scope.companyId, delivery.id, delivery.token],
    );
  });

  const results: [SendResult, string | null, string | null][] = [
    [{ state: 'FAILED', code: 'UPLOAD_DENIED' }, null, 'UPLOAD_DENIED'],
    [{ state: 'SUBMITTED', messageId: 'document-id' }, 'document-id', null],
    [{ state: 'UNCERTAIN', code: 'META_TIMEOUT' }, null, 'META_TIMEOUT'],
  ];
  it.each(results)(
    'finalizes %j once for the held lease',
    async (result, providerId, errorCode) => {
      const { manager, query, respond } = postgresFixture();
      respond('UPDATE', [{ id: delivery.id }]);
      respond('UPDATE');

      await expect(
        finishReportDelivery(manager, delivery, result),
      ).resolves.toBe(true);
      await expect(
        finishReportDelivery(manager, delivery, result),
      ).resolves.toBe(false);
      expect(query).toHaveBeenCalledWith(
        expect.stringMatching(
          /lease_token = \$3[\s\S]+\$4::public\.wa_state = 'FAILED' OR content->>'stage' = 'SENDING_DOCUMENT'/,
        ),
        [
          scope.companyId,
          delivery.id,
          delivery.token,
          result.state,
          providerId,
          errorCode,
        ],
      );
    },
  );
});
