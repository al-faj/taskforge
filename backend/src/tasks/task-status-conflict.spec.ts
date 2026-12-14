import { Role, TaskStatus } from '@prisma/client';
import { describe, expect, it, vi } from 'vitest';
import { TasksService } from './tasks.service.js';

describe('Stale task status protection', () => {
  it('rejects stale client status before performing a mutation', async () => {
    const transaction = vi.fn();

    const service = Object.assign(
      Object.create(TasksService.prototype) as TasksService,
      {
        prisma: {
          task: {
            findFirst: vi.fn().mockResolvedValue({
              id: 'task-1',
              organizationId: 'org-1',
              projectId: 'project-1',
              status: TaskStatus.IN_REVIEW,
              assigneeId: 'user-1',
            }),
          },
          $transaction: transaction,
        },
        getMembership: vi.fn().mockResolvedValue({
          role: Role.ADMIN,
        }),
        assertProjectActive: vi.fn().mockResolvedValue(undefined),
      },
    );

    await expect(service.changeStatus('user-1', {
      organizationId: 'org-1',
      taskId: 'task-1',
      status: TaskStatus.IN_PROGRESS,
      expectedStatus: TaskStatus.TODO,
    })).rejects.toThrow(
      'Task status changed; refresh and try again',
    );

    expect(transaction).not.toHaveBeenCalled();
  });
});
