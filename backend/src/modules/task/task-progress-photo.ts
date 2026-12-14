import { ConflictException } from '@nestjs/common';
import { createHash, randomUUID } from 'node:crypto';
import type { EntityManager } from 'typeorm';
import { completionPhoto } from './completion-photo';

export type ProgressAction = 'COMPLETED' | 'PROGRESS' | 'INCOMPLETE';

export type ProgressPhoto = NonNullable<ReturnType<typeof completionPhoto>> & {
  sha256: string;
};

export function validatedProgressPhoto(
  upload: Parameters<typeof completionPhoto>[0],
): ProgressPhoto | null {
  const photo = completionPhoto(upload);
  return (
    photo && {
      ...photo,
      sha256: createHash('sha256').update(photo.bytes).digest('hex'),
    }
  );
}

export type ProgressReplay = {
  matches: boolean;
  bytes: Buffer | null;
  sha256: string | null;
  size: number | null;
};

export function matchesProgressPhoto(
  replay: ProgressReplay,
  photo: ProgressPhoto | null,
) {
  if (replay.sha256)
    return (
      photo?.sha256 === replay.sha256 && photo.bytes.length === replay.size
    );
  return replay.bytes ? photo?.bytes.equals(replay.bytes) === true : !photo;
}

export type ProgressSubmission = {
  action: ProgressAction;
  requestKey: string | null;
  note: string | null;
  amount: number | null;
  reason: string | null;
};

type PhotoReservation = {
  operationKey: string;
  submissionSha256: string;
};

export function photoReservation(
  submission: ProgressSubmission,
  photo: ProgressPhoto,
  employeeQuickUpdate = false,
): PhotoReservation {
  const { action, note, amount, reason, requestKey } = submission;
  const payload = [action, note, amount, reason, photo.mime, photo.sha256];
  const submissionSha256 = createHash('sha256')
    .update(JSON.stringify(payload))
    .digest('hex');
  // Supervisors can retry a terminal completion by payload. Employees can
  // submit the same completion as a new update with its own photo.
  const operationKey =
    action === 'COMPLETED' && !employeeQuickUpdate
      ? `completed:${submissionSha256}`
      : requestKey
        ? `request:${requestKey}`
        : `attempt:${randomUUID()}`;
  return { operationKey, submissionSha256 };
}

export async function reservedProgressPhoto(
  manager: EntityManager,
  companyId: string,
  assignmentId: string,
  requestKey: string | null,
  reservation?: PhotoReservation,
): Promise<string | undefined> {
  const [existing]: { drive_file_id: string; submission_sha256: string }[] =
    await manager.query(
      `SELECT drive_file_id, submission_sha256
       FROM public.task_progress_photo_uploads
       WHERE company_id = $1 AND assignment_id = $2
         AND (operation_key = $3 OR client_request_key = $4::uuid)
       ORDER BY (client_request_key = $4::uuid) DESC NULLS LAST
       LIMIT 1`,
      [companyId, assignmentId, reservation?.operationKey ?? null, requestKey],
    );
  if (existing && existing.submission_sha256 !== reservation?.submissionSha256)
    throw new ConflictException(
      'This progress submission already has a different photo request.',
    );
  return existing?.drive_file_id;
}

export async function reserveProgressPhoto(
  manager: EntityManager,
  companyId: string,
  assignmentId: string,
  requestKey: string | null,
  reservation: PhotoReservation,
  candidate: string | undefined,
): Promise<string | undefined> {
  // Callers hold the existing task and assignment locks for this lookup and insert.
  const existing = await reservedProgressPhoto(
    manager,
    companyId,
    assignmentId,
    requestKey,
    reservation,
  );
  if (existing || !candidate) return existing;
  await manager.query(
    `INSERT INTO public.task_progress_photo_uploads
       (company_id, assignment_id, operation_key, client_request_key, submission_sha256, drive_file_id)
     VALUES ($1, $2, $3, $4, $5, $6)`,
    [
      companyId,
      assignmentId,
      reservation.operationKey,
      requestKey,
      reservation.submissionSha256,
      candidate,
    ],
  );
  return candidate;
}
