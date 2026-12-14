export function isDrivePhotoLink(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length <= 2048 &&
    value.startsWith('https://drive.google.com/') &&
    !/[\\\s\p{Cc}]/u.test(value)
  );
}
