import { describe, expect, it } from 'vitest';
import { validateTaskSchedule } from './task-schedule.js';

describe('Task scheduling', () => {
  const start = new Date('2027-01-01T00:00:00Z');
  const end = new Date('2027-01-10T00:00:00Z');

  it('accepts valid schedules', () => {
    expect(() => validateTaskSchedule(start, end)).not.toThrow();
  });

  it('accepts equal dates', () => {
    expect(() => validateTaskSchedule(start, start)).not.toThrow();
  });

  it('preserves unscheduled tasks', () => {
    expect(() => validateTaskSchedule(null, null)).not.toThrow();
    expect(() => validateTaskSchedule(undefined, end)).not.toThrow();
    expect(() => validateTaskSchedule(start, null)).not.toThrow();
  });

  it('rejects reversed schedules', () => {
    expect(() => validateTaskSchedule(end, start))
      .toThrow('Invalid task date range');
  });

  it('rejects invalid dates', () => {
    expect(() => validateTaskSchedule(new Date(NaN), end))
      .toThrow('Invalid task date range');

    expect(() => validateTaskSchedule(start, new Date(NaN)))
      .toThrow('Invalid task date range');
  });
});
