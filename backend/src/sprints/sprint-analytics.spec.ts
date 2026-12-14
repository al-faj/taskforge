import { describe, expect, it } from 'vitest';
import { calculateBurndown } from './sprint-analytics.js';

const start = new Date('2027-01-01T00:00:00Z');
const observed = new Date('2027-01-08T00:00:00Z');
const end = new Date('2027-01-15T00:00:00Z');
const middle = new Date('2027-01-04T00:00:00Z');

type Input = Parameters<typeof calculateBurndown>[0];

function calculate(overrides: Partial<Input> = {}) {
  return calculateBurndown({
    startedAt: start,
    endDate: end,
    observedAt: observed,
    baseline: 2,
    tasks: [
      { taskId: 'a', state: 'DONE' },
      { taskId: 'b', state: 'OPEN' },
    ],
    events: [
      {
        taskId: 'a',
        type: 'TASK_APPROVED',
        details: { old: 'IN_REVIEW', new: 'DONE' },
        createdAt: middle,
      },
    ],
    truncated: false,
    ...overrides,
  });
}

describe('Sprint burndown analytics', () => {
  it('uses recorded completion events', () => {
    const result = calculate();

    expect(result.historyAvailable).toBe(true);
    expect(result.points[0].actual).toBe(2);

    expect(result.points.find(
      point => point.at.getTime() === observed.getTime(),
    )?.actual).toBe(1);
  });

  it('does not fabricate future actual values', () => {
    expect(calculate().points.filter(
      point => point.at > observed,
    ).every(point => point.actual === null)).toBe(true);
  });

  it('reaches zero ideal remaining at the deadline', () => {
    expect(calculate().points.find(
      point => point.at.getTime() === end.getTime(),
    )?.ideal).toBe(0);
  });

  it('detects missing completion history', () => {
    const result = calculate({ events: [] });

    expect(result.historyAvailable).toBe(false);

    expect(result.points.filter(point =>
      point.at > start && point.at < observed,
    ).every(point => point.actual === null)).toBe(true);
  });

  it('handles reopened tasks', () => {
    const result = calculate({
      tasks: [
        { taskId: 'a', state: 'OPEN' },
        { taskId: 'b', state: 'OPEN' },
      ],
      events: [
        {
          taskId: 'a',
          type: 'TASK_APPROVED',
          details: { old: 'IN_REVIEW', new: 'DONE' },
          createdAt: middle,
        },
        {
          taskId: 'a',
          type: 'TASK_STATUS_CHANGED',
          details: { old: 'DONE', new: 'TODO' },
          createdAt: observed,
        },
      ],
    });

    expect(result.historyAvailable).toBe(true);

    expect(result.points.find(
      point => point.at.getTime() === observed.getTime(),
    )?.actual).toBe(2);
  });

  it('handles deleted tasks without counting them as completed', () => {
    const result = calculate({
      tasks: [
        { taskId: 'a', state: 'REMOVED' },
        { taskId: 'b', state: 'OPEN' },
      ],
      events: [
        {
          taskId: 'a',
          type: 'TASK_DELETED',
          details: {},
          createdAt: middle,
        },
      ],
    });

    expect(result.historyAvailable).toBe(true);

    expect(result.points.find(
      point => point.at.getTime() === observed.getTime(),
    )?.actual).toBe(1);
  });

  it('marks truncated event history as incomplete', () => {
    expect(calculate({
      truncated: true,
    }).historyAvailable).toBe(false);
  });

  it('handles empty sprints', () => {
    const result = calculate({
      baseline: 0,
      tasks: [],
      events: [],
    });

    expect(result.historyAvailable).toBe(true);

    expect(result.points.every(
      point => point.ideal === 0,
    )).toBe(true);
  });
});
