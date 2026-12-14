export function whatsappLogMessageId(value: unknown) {
  return typeof value === 'string' &&
    value.length <= 255 &&
    /^wamid\.[A-Za-z0-9+/_-]+={0,2}$/.test(value) &&
    /[A-Za-z]/.test(value.slice(6))
    ? value
    : undefined;
}

export function maskWhatsAppNumber(value: unknown) {
  const digits = typeof value === 'string' ? value.replace(/^\+/, '') : '';
  return /^[1-9]\d{4,14}$/.test(digits)
    ? digits.slice(-4).padStart(digits.length, '*')
    : '[unavailable]';
}

export function redactWhatsAppLogText(
  value: unknown,
  sensitiveValues: readonly string[] = [],
) {
  if (typeof value !== 'string') return undefined;
  let text = value;
  const secrets = [
    process.env.WHATSAPP_APP_SECRET,
    process.env.WHATSAPP_GRAPH_API_TOKEN?.trim(),
    process.env.WHATSAPP_VERIFY_TOKEN,
    ...sensitiveValues,
  ]
    .filter((secret): secret is string => Boolean(secret))
    .sort((left, right) => right.length - left.length);
  for (const secret of secrets) {
    const escaped = secret.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    text = text.replace(new RegExp(escaped, 'gi'), '[redacted]');
  }
  return text
    .replace(
      /\b(?:authorization|access[ _-]?token|app[ _-]?secret)["']?\s*[:=][^\r\n]*/gi,
      '[redacted]',
    )
    .replace(/\bBearer\s+\S+/gi, '[redacted]')
    .replace(/\bEAA[A-Za-z0-9_-]{16,}\b/g, '[redacted]')
    .replace(/\+?\d(?:[ ().\t-]*\d){4,}/g, '[number redacted]')
    .slice(0, 1000);
}
