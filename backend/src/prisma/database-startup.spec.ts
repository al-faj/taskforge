import { describe, expect, it, vi } from 'vitest';
import { connectDatabaseAtStartup } from './database-startup.js';
import { StartupTimeoutError } from '../common/startup-timeout.js';

describe('Database startup connection recovery', () => {
  it('connects immediately when the database is available', async () => {
    const connect = vi.fn().mockResolvedValue(undefined);
    const wait = vi.fn().mockResolvedValue(undefined);

    await connectDatabaseAtStartup(connect, wait);

    expect(connect).toHaveBeenCalledOnce();
    expect(wait).not.toHaveBeenCalled();
  });

  it('recovers from transient Prisma connection failures', async () => {
    const connect = vi.fn()
      .mockRejectedValueOnce({ errorCode: 'P1001' })
      .mockRejectedValueOnce({ code: 'P1002' })
      .mockResolvedValue(undefined);

    const wait = vi.fn().mockResolvedValue(undefined);

    await connectDatabaseAtStartup(connect, wait);

    expect(connect).toHaveBeenCalledTimes(3);
    expect(wait.mock.calls).toEqual([[1000], [2000]]);
  });

  it('stops after three failed attempts', async () => {
    const error = { errorCode: 'P1001' };
    const connect = vi.fn().mockRejectedValue(error);
    const wait = vi.fn().mockResolvedValue(undefined);

    await expect(
      connectDatabaseAtStartup(connect, wait),
    ).rejects.toBe(error);

    expect(connect).toHaveBeenCalledTimes(3);
    expect(wait).toHaveBeenCalledTimes(2);
  });

  it.each(['P1000', 'P1003', 'P1011'])(
    'does not retry non-transient error %s',
    async (code) => {
      const error = { errorCode: code };
      const connect = vi.fn().mockRejectedValue(error);
      const wait = vi.fn().mockResolvedValue(undefined);

      await expect(
        connectDatabaseAtStartup(connect, wait),
      ).rejects.toBe(error);

      expect(connect).toHaveBeenCalledOnce();
      expect(wait).not.toHaveBeenCalled();
    },
  );

  it('does not retry unknown errors', async () => {
    const error = new Error('Unexpected startup failure');
    const connect = vi.fn().mockRejectedValue(error);
    const wait = vi.fn().mockResolvedValue(undefined);

    await expect(
      connectDatabaseAtStartup(connect, wait),
    ).rejects.toBe(error);

    expect(connect).toHaveBeenCalledOnce();
    expect(wait).not.toHaveBeenCalled();
  });

  it('never overlaps connection attempts after a timeout', async () => {
    vi.useFakeTimers();

    try {
      const connect = vi.fn(
        () => new Promise<void>(() => {}),
      );

      const wait = vi.fn().mockResolvedValue(undefined);

      const result = connectDatabaseAtStartup(connect, wait)
        .catch((error: unknown) => error);

      await vi.advanceTimersByTimeAsync(10_000);

      expect(await result).toBeInstanceOf(StartupTimeoutError);
      expect(connect).toHaveBeenCalledOnce();
      expect(wait).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });
});
