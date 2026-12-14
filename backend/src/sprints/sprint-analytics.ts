import { TaskStatus } from '@prisma/client';

type State = 'OPEN' | 'DONE' | 'REMOVED';

type RecordedEvent = {
  taskId: string;
  type: string;
  details: unknown;
  createdAt: Date;
};

type FinalTask = {
  taskId: string;
  state: State;
};

type BurndownInput = {
  startedAt: Date;
  endDate: Date;
  observedAt: Date;
  baseline: number;
  tasks: FinalTask[];
  events: RecordedEvent[];
  truncated: boolean;
};

export function calculateBurndown(input: BurndownInput) {
  const start = input.startedAt.getTime();
  const observed = Math.max(start, input.observedAt.getTime());
  const target = Math.max(start + 1, input.endDate.getTime());
  const horizon = Math.max(observed, target);

  const states = new Map<string, State>(
    input.tasks.map(task => [task.taskId, 'OPEN']),
  );

  let historyAvailable =
    !input.truncated &&
    states.size === input.baseline;

  let remaining = input.baseline;

  const changes: { at: number; remaining: number }[] = [];

  const events = [...input.events].sort(
    (a, b) => a.createdAt.getTime() - b.createdAt.getTime(),
  );

  for (const event of events) {
    const at = event.createdAt.getTime();

    if (at < start || at > observed) continue;

    const previous = states.get(event.taskId);

    if (!previous || previous === 'REMOVED') {
      historyAvailable = false;
      continue;
    }

    let next: State;

    if (event.type === 'TASK_DELETED') {
      next = 'REMOVED';
    } else {
      const details = event.details as {
        old?: TaskStatus;
        new?: TaskStatus;
      } | null;

      if (
        !details?.old ||
        !details?.new ||
        !Object.values(TaskStatus).includes(details.old) ||
        !Object.values(TaskStatus).includes(details.new)
      ) {
        historyAvailable = false;
        continue;
      }

      const expected =
        details.old === TaskStatus.DONE ? 'DONE' : 'OPEN';

      if (expected !== previous) {
        historyAvailable = false;
      }

      next = details.new === TaskStatus.DONE
        ? 'DONE'
        : 'OPEN';
    }

    remaining += Number(next === 'OPEN')
      - Number(previous === 'OPEN');

    states.set(event.taskId, next);
    changes.push({ at, remaining });
  }

  for (const task of input.tasks) {
    if (states.get(task.taskId) !== task.state) {
      historyAvailable = false;
    }
  }

  const actualRemaining = input.tasks.filter(
    task => task.state === 'OPEN',
  ).length;

  const times = new Set<number>([
    start,
    observed,
    target,
  ]);

  // Bounded number of points regardless of sprint duration.
  for (let i = 1; i < 24; i++) {
    times.add(Math.round(
      start + (horizon - start) * i / 24,
    ));
  }

  let index = 0;
  let recordedRemaining = input.baseline;

  const points = [...times]
    .sort((a, b) => a - b)
    .map(at => {
      while (
        index < changes.length &&
        changes[index].at <= at
      ) {
        recordedRemaining = changes[index].remaining;
        index++;
      }

      let actual: number | null = null;

      if (at === observed) {
        actual = actualRemaining;
      } else if (at === start) {
        actual = input.baseline;
      } else if (at < observed && historyAvailable) {
        actual = recordedRemaining;
      }

      const ideal = Math.max(
        0,
        Math.round(
          input.baseline *
          (1 - (at - start) / (target - start)),
        ),
      );

      return {
        at: new Date(at),
        ideal,
        actual,
      };
    });

  return {
    historyAvailable,
    points,
  };
}
