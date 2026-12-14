import { createHash } from 'node:crypto';
import { NotFoundException } from '@nestjs/common';

export type DashboardAnchor = { time: string; id: string };
export type DashboardPagination = {
  binding: string;
  anchors: (DashboardAnchor | null)[];
  next?: DashboardAnchor;
};
export const cursorBinding = (context: unknown) =>
  createHash('sha256').update(JSON.stringify(context)).digest('hex');

export function validAnchor(value: DashboardAnchor) {
  return (
    value &&
    typeof value === 'object' &&
    typeof value.time === 'string' &&
    /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z$/.test(value.time) &&
    Number.isFinite(Date.parse(value.time)) &&
    new Date(value.time).toISOString().slice(0, 19) ===
      value.time.slice(0, 19) &&
    typeof value.id === 'string' &&
    /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(value.id)
  );
}
export function validatePagination(value: DashboardPagination, page: number) {
  if (
    !value ||
    !/^[a-f0-9]{64}$/.test(value.binding) ||
    !Array.isArray(value.anchors) ||
    value.anchors.length !== page ||
    value.anchors[0] !== null ||
    !value.anchors.slice(1).every(validAnchor) ||
    (value.next !== undefined && !validAnchor(value.next))
  )
    throw new NotFoundException();
  const sequence = [
    ...value.anchors.slice(1),
    ...(value.next ? [value.next] : []),
  ];
  for (let i = 1; i < sequence.length; i++) {
    const a = sequence[i - 1],
      b = sequence[i];
    if (!(a.time > b.time || (a.time === b.time && a.id < b.id)))
      throw new NotFoundException();
  }
}
