export type RecipientWindowState =
  | 'RECIPIENT_WINDOW_OPEN'
  | 'RECIPIENT_WINDOW_NOT_RECORDED'
  | 'RECIPIENT_WINDOW_EXPIRED'
  | 'RECIPIENT_WINDOW_TIMESTAMP_IN_FUTURE';

export function isWhatsAppNotificationTestMode() {
  return (
    process.env.NODE_ENV === 'development' &&
    !process.env.CI &&
    !process.env.VERCEL &&
    process.env.WHATSAPP_TASK_NOTIFICATION_TEST_MODE === 'true'
  );
}
