import { ConfigService } from '@nestjs/config';
import { describe, expect, it, vi } from 'vitest';
import { validateSync } from 'class-validator';
import { PasswordRecoveryQueueService } from './password-recovery-queue.service.js';
import { PasswordRecoveryProcessor } from './password-recovery.processor.js';
import { ResetPasswordInput } from './dto/password-recovery.input.js';

function setupQueue() {
  const add = vi.fn().mockResolvedValue({});

  const queue = {
    add,
  };

  const service = new PasswordRecoveryQueueService(
    queue as never,
    new ConfigService({
      FRONTEND_URL: 'https://taskforge.example.invalid',
      JWT_ACCESS_SECRET: 'synthetic-test-secret-only',
    }),
  );

  return { service, add };
}

describe('Password recovery queue', () => {
  it('queues a normalized email without a raw reset token', async () => {
    const { service, add } = setupQueue();

    expect(await service.request('USER@example.com')).toBe(true);

    expect(add).toHaveBeenCalledWith(
      'request-password-reset',
      {
        email: 'user@example.com',
        requestedAt: expect.any(Number),
      },
      expect.objectContaining({
        attempts: 1,
        removeOnComplete: true,
        removeOnFail: true,
      }),
    );
  });


  it('uses the same deduplication key for differently cased emails', async () => {
    const { service, add } = setupQueue();

    await service.request('USER@example.com');
    await service.request('user@example.com');

    const first = add.mock.calls[0][2].deduplication;
    const second = add.mock.calls[1][2].deduplication;

    expect(first).toEqual(second);
    expect(first.id).not.toContain('user@example.com');
    expect(first.id).toMatch(/^[a-f0-9]{64}$/);
    expect(first.ttl).toBe(120_000);
  });

  it('returns generic success for deduplicated requests', async () => {
    const { service, add } = setupQueue();

    add.mockResolvedValue({ id: 'existing-job' });

    expect(await service.request('user@example.com'))
      .toBe(true);
  });

  it('rejects invalid email before accessing Redis', async () => {
    const { service, add } = setupQueue();

    await expect(service.request('invalid-email'))
      .rejects.toThrow('Invalid email address');

    expect(add).not.toHaveBeenCalled();
  });

  it('fails safely without exposing Redis error details', async () => {
    const { service, add } = setupQueue();

    add.mockRejectedValueOnce(
      new Error('Synthetic confidential Redis detail'),
    );

    await expect(service.request('user@example.com'))
      .rejects.toThrow(
        'Password recovery is temporarily unavailable',
      );
  });
});

describe('Password recovery worker', () => {
  function setupWorker() {
    const deliver = vi.fn().mockResolvedValue(undefined);

    return {
      deliver,
      processor: new PasswordRecoveryProcessor(
        { deliver } as never,
      ),
    };
  }

  function job(
    requestedAt = Date.now(),
    email = 'user@example.com',
  ) {
    return {
      name: 'request-password-reset',
      data: { email, requestedAt },
    } as never;
  }

  it('delivers a valid recovery request', async () => {
    const { deliver, processor } = setupWorker();

    await processor.process(job());

    expect(deliver).toHaveBeenCalledWith(
      'user@example.com',
    );
  });

  it('discards stale recovery requests', async () => {
    const { deliver, processor } = setupWorker();

    await processor.process(
      job(Date.now() - 6 * 60_000),
    );

    expect(deliver).not.toHaveBeenCalled();
  });

  it('discards malformed email addresses', async () => {
    const { deliver, processor } = setupWorker();

    await processor.process(
      job(Date.now(), 'invalid-email'),
    );

    expect(deliver).not.toHaveBeenCalled();
  });

  it('sanitizes delivery failures', async () => {
    const { deliver, processor } = setupWorker();

    deliver.mockRejectedValueOnce(
      new Error('Synthetic confidential email detail'),
    );

    await expect(processor.process(job()))
      .rejects.toThrow('Password recovery delivery failed');
  });
});

describe('Reset password validation', () => {
  function errors(password: string) {
    return validateSync(Object.assign(
      new ResetPasswordInput(),
      {
        token: 'a'.repeat(64),
        password,
      },
    ));
  }

  it('accepts a valid password', () => {
    expect(errors('Synthetic123!')).toHaveLength(0);
  });

  it('rejects short passwords', () => {
    expect(errors('short').length).toBeGreaterThan(0);
  });

  it('rejects passwords exceeding the UTF-8 byte limit', () => {
    expect(errors('é'.repeat(40)).length)
      .toBeGreaterThan(0);
  });

  it('rejects control characters', () => {
    expect(errors('Synthetic\nPassword').length)
      .toBeGreaterThan(0);
  });
});
