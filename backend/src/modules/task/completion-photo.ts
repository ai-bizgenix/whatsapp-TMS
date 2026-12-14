import { BadRequestException } from '@nestjs/common';

export const maxCompletionPhotoBytes = 2 * 1024 * 1024;

export function completionPhoto(file?: { buffer: Buffer; mimetype: string }) {
  if (!file) return null;
  const { buffer, mimetype } = file;
  if (buffer.length > maxCompletionPhotoBytes)
    throw new BadRequestException('Choose a photo under 2 MB.');

  const jpeg = buffer.subarray(0, 3).equals(Buffer.from([0xff, 0xd8, 0xff]));
  const png = buffer
    .subarray(0, 8)
    .equals(Buffer.from('89504e470d0a1a0a', 'hex'));
  const webp =
    buffer.subarray(0, 4).toString('ascii') === 'RIFF' &&
    buffer.subarray(8, 12).toString('ascii') === 'WEBP';
  if (
    (mimetype === 'image/jpeg' && jpeg) ||
    (mimetype === 'image/png' && png) ||
    (mimetype === 'image/webp' && webp)
  )
    return { bytes: buffer, mime: mimetype };
  throw new BadRequestException('Choose a JPEG, PNG or WebP photo.');
}
