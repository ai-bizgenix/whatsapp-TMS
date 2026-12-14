import { randomInt } from 'node:crypto';

const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';
export const taskReferenceIdAttempts = 10;

export function generateTaskReferenceId() {
  let suffix = '';
  for (let index = 0; index < 6; index++) {
    suffix += alphabet[randomInt(alphabet.length)];
  }
  return 'TSK-' + suffix;
}
