import { BadRequestException } from '@nestjs/common';

export function validateTaskSchedule(
  startDate: Date | null | undefined,
  dueDate: Date | null | undefined,
): void {
  for (const value of [startDate, dueDate]) {
    if (
      value != null &&
      (!(value instanceof Date) || !Number.isFinite(value.getTime()))
    ) {
      throw new BadRequestException('Invalid task date range');
    }
  }

  if (startDate && dueDate && startDate > dueDate) {
    throw new BadRequestException('Invalid task date range');
  }
}
