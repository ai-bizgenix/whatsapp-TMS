import { BadRequestException } from '@nestjs/common';
import { QueryFailedError } from 'typeorm';
import { text } from '../core/core.service';

export function taskQueryString(value: unknown, field: string) {
  if (value === undefined) return undefined;
  if (typeof value !== 'string' || value.includes('\u0000')) {
    throw new BadRequestException(`${field} must be a single text value.`);
  }
  return value;
}

export function requireTaskBody(body: unknown) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw new BadRequestException('Check the task details.');
  }
}

export function taskImportance(value: unknown) {
  if (value === undefined || typeof value === 'boolean') return value;
  throw new BadRequestException('isImportant must be a boolean.');
}

export function taskText(value: unknown, max: number, required = true) {
  const checked = text(value, max, required);
  if (checked.includes('\u0000')) {
    throw new BadRequestException('Task text cannot contain null characters.');
  }
  return checked;
}

export function invalidTaskDate(error: unknown): never {
  // PostgreSQL and JavaScript accept different timestamp representations.
  if (error instanceof QueryFailedError) {
    const { code } = error.driverError as { code?: string };
    if (code === '22007' || code === '22008' || code === '22009') {
      throw new BadRequestException('Enter a valid due date.');
    }
  }
  throw error;
}
