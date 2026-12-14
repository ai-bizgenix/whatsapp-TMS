import { MetaWhatsappClient } from './meta-whatsapp.client';

describe('Meta WhatsApp PDF documents', () => {
  const client = new MetaWhatsappClient();
  const originalEnvironment = process.env;
  const pdf = Buffer.from('%PDF-1.7\r\n\x00\xff\r\n%%EOF', 'latin1');
  const filename = 'PSA_Daily_Report_2026-12-07.pdf';
  const caption = 'PSA Daily Report generated for 2026-12-07.';
  const mediaId = '1037543291543636';
  const recipient = '+910000000001';
  const response = (payload: object, status = 200) =>
    new Response(JSON.stringify(payload), { status });
  let fetchMock: jest.SpyInstance;

  beforeEach(() => {
    process.env = {
      NODE_ENV: 'development',
      WHATSAPP_PHONE_NUMBER_ID: ' 123456 ',
      WHATSAPP_GRAPH_API_TOKEN: ' fixture-token ',
      WHATSAPP_GRAPH_API_VERSION: ' v25.0 ',
    };
    fetchMock = jest
      .spyOn(globalThis, 'fetch')
      .mockResolvedValue(response({ id: mediaId }));
  });

  afterEach(() => {
    process.env = originalEnvironment;
    jest.restoreAllMocks();
  });

  it('uploads the exact PDF bytes as an authenticated multipart PDF', async () => {
    await expect(client.uploadPdf(pdf, filename)).resolves.toEqual({
      state: 'UPLOADED',
      mediaId,
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, options] = fetchMock.mock.calls[0];
    expect(url).toBe('https://graph.facebook.com/v25.0/123456/media');
    expect(options).toMatchObject({ method: 'POST', redirect: 'error' });
    const request = new Request(url, options);
    expect(request.headers.get('Authorization')).toBe('Bearer fixture-token');
    expect(request.headers.get('Content-Type')).toMatch(
      /^multipart\/form-data; boundary=/,
    );
    const form = await request.formData();
    expect([...form.keys()].sort()).toEqual(['file', 'messaging_product']);
    expect(form.get('messaging_product')).toBe('whatsapp');
    const file = form.get('file');
    if (!file || typeof file === 'string')
      throw new Error('Expected a PDF file part');
    expect(file.name).toBe(filename);
    expect(file.type).toBe('application/pdf');
    expect(Buffer.from(await file.arrayBuffer())).toEqual(pdf);
  });

  it('sends the uploaded PDF with its caption in one document request', async () => {
    fetchMock.mockResolvedValue(
      response({ messages: [{ id: 'wamid.document' }] }),
    );
    await expect(
      client.sendDocument(recipient, mediaId, filename, caption),
    ).resolves.toEqual({
      state: 'SUBMITTED',
      messageId: 'wamid.document',
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, options] = fetchMock.mock.calls[0];
    expect(url).toBe('https://graph.facebook.com/v25.0/123456/messages');
    expect(options.headers).toEqual({
      Authorization: 'Bearer fixture-token',
      'Content-Type': 'application/json',
    });
    expect(JSON.parse(options.body)).toEqual({
      messaging_product: 'whatsapp',
      recipient_type: 'individual',
      to: recipient.slice(1),
      type: 'document',
      document: { id: mediaId, filename, caption },
    });
  });

  it('reports a rejected upload with sanitized provider diagnostics', async () => {
    fetchMock.mockResolvedValue(
      response(
        {
          error: {
            code: 131053,
            message: `Error with ${filename} using fixture-token`,
            error_data: { details: filename },
          },
        },
        400,
      ),
    );
    const result = await client.uploadPdf(pdf, filename);
    expect(result).toMatchObject({ state: 'FAILED', code: 'META_131053' });
    expect(JSON.stringify(result)).not.toContain(filename);
    expect(JSON.stringify(result)).not.toContain('fixture-token');
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it.each([{}, { id: 'invalid' }, { id: 123 }])(
    'treats missing or malformed media IDs as uncertain (%j)',
    async (payload) => {
      fetchMock.mockResolvedValue(response(payload));
      await expect(client.uploadPdf(pdf, filename)).resolves.toEqual({
        state: 'UNCERTAIN',
        code: 'MISSING_PROVIDER_MEDIA_ID',
      });
      expect(fetchMock).toHaveBeenCalledTimes(1);
    },
  );

  it('treats transport errors on upload as uncertain', async () => {
    fetchMock.mockRejectedValue(new Error('mock timeout'));
    await expect(client.uploadPdf(pdf, filename)).resolves.toEqual({
      state: 'UNCERTAIN',
      code: 'META_MEDIA_TRANSPORT_ERROR',
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it.each([
    [
      response({ error: { code: 131047, message: caption } }, 400),
      { state: 'FAILED', code: 'META_131047' },
    ],
    [response({}, 503), { state: 'UNCERTAIN', code: 'HTTP_503' }],
    [response({}), { state: 'UNCERTAIN', code: 'MISSING_PROVIDER_MESSAGE_ID' }],
  ])(
    'distinguishes rejected and uncertain document responses',
    async (reply, result) => {
      fetchMock.mockResolvedValue(reply);
      const sent = await client.sendDocument(
        recipient,
        mediaId,
        filename,
        caption,
      );
      expect(sent).toMatchObject(result);
      expect(JSON.stringify(sent)).not.toContain(caption);
      expect(fetchMock).toHaveBeenCalledTimes(1);
    },
  );

  it('treats transport errors on document send as uncertain', async () => {
    fetchMock.mockRejectedValue(new Error('mock timeout'));
    await expect(
      client.sendDocument(recipient, mediaId, filename, caption),
    ).resolves.toEqual({
      state: 'UNCERTAIN',
      code: 'META_TRANSPORT_ERROR',
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('does not submit malformed PDF data, filenames, media IDs, or recipients', async () => {
    await expect(client.uploadPdf(Buffer.alloc(0), filename)).resolves.toEqual({
      state: 'FAILED',
      code: 'INVALID_PDF_MEDIA',
    });
    await expect(client.uploadPdf(pdf, '../report.pdf')).resolves.toEqual({
      state: 'FAILED',
      code: 'INVALID_PDF_MEDIA',
    });
    for (const [to, id] of [
      ['invalid', mediaId],
      [recipient, 'https://invalid.test/pdf'],
    ]) {
      await expect(
        client.sendDocument(to, id, filename, caption),
      ).resolves.toEqual({ state: 'FAILED', code: 'INVALID_DOCUMENT_PAYLOAD' });
    }
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it.each(['', ' ', 'x'.repeat(1025)])(
    'rejects a blank or oversized document caption',
    async (invalidCaption) => {
      await expect(
        client.sendDocument(recipient, mediaId, filename, invalidCaption),
      ).resolves.toEqual({ state: 'FAILED', code: 'INVALID_DOCUMENT_PAYLOAD' });
      expect(fetchMock).not.toHaveBeenCalled();
    },
  );

  it.each(['TMS_ISOLATED_TEST', 'TMS_DISABLE_WHATSAPP'])(
    'skips media and document requests under %s',
    async (flag) => {
      process.env[flag] = flag === 'TMS_ISOLATED_TEST' ? '1' : 'true';
      const expected = { state: 'FAILED', code: 'DELIVERY_DISABLED' };
      await expect(client.uploadPdf(pdf, filename)).resolves.toEqual(expected);
      await expect(
        client.sendDocument(recipient, mediaId, filename, caption),
      ).resolves.toEqual(expected);
      expect(fetchMock).not.toHaveBeenCalled();
    },
  );

  it('requires a configured Graph API version for upload and send', async () => {
    delete process.env.WHATSAPP_GRAPH_API_VERSION;
    const expected = { state: 'FAILED', code: 'GRAPH_NOT_CONFIGURED' };
    await expect(client.uploadPdf(pdf, filename)).resolves.toEqual(expected);
    await expect(
      client.sendDocument(recipient, mediaId, filename, caption),
    ).resolves.toEqual(expected);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
