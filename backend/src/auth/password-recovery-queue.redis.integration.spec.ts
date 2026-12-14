import { randomUUID } from 'node:crypto';
import { ConfigService } from '@nestjs/config';
import { Queue, Worker } from 'bullmq';
import { describe, expect, it, vi } from 'vitest';
import {
  PasswordRecoveryQueueService,
  type PasswordRecoveryJob,
} from './password-recovery-queue.service.js';

const port = process.env.TASKFORGE_RAG_QA_REDIS_PORT;
const password = process.env.TASKFORGE_RAG_QA_REDIS_PASSWORD;
const database = process.env.TASKFORGE_RAG_QA_DATABASE_URL;

describe.skipIf(!port || !password || !database)(
  'Password recovery Redis integration',
  () => {
    it('deduplicates concurrent requests even after job completion', async () => {
      const db = new URL(database!);

      if (
        db.hostname !== '127.0.0.1' ||
        db.username !== 'rag_qa' ||
        db.pathname !== '/taskforge_rag_qa' ||
        process.env.DATABASE_URL !== database
      ) {
        throw new Error('Unsafe integration environment');
      }

      const connection = {
        host: '127.0.0.1',
        port: Number(port),
        password,
        maxRetriesPerRequest: null,
      };

      const name = 'recovery-qa-' + randomUUID();

      const queue = new Queue<PasswordRecoveryJob>(
        name,
        { connection },
      );

      const deliver = vi.fn(async (_email: string) => undefined);

      const worker = new Worker<PasswordRecoveryJob>(
        name,
        async job => {
          await deliver(job.data.email);
        },
        { connection },
      );

      try {
        await worker.waitUntilReady();

        const service = new PasswordRecoveryQueueService(
          queue,
          new ConfigService({
            FRONTEND_URL: 'https://taskforge.example.invalid',
            JWT_ACCESS_SECRET: 'synthetic-qa-secret-only',
          }),
        );

        const email = randomUUID() + '@example.invalid';

        const results = await Promise.all(
          Array.from({ length: 10 }, () =>
            service.request(email),
          ),
        );

        expect(results.every(Boolean)).toBe(true);

        await vi.waitFor(async () => {
          expect(deliver).toHaveBeenCalledTimes(1);

          expect(await queue.getJobCounts(
            'waiting', 'active',
          )).toMatchObject({
            waiting: 0,
            active: 0,
          });
        }, {
          timeout: 5000,
          interval: 50,
        });

        // The first job has already completed.
        // The cooldown must still suppress a repeat request.
        expect(await service.request(email.toUpperCase()))
          .toBe(true);

        const other = randomUUID() + '@example.invalid';

        expect(await service.request(other)).toBe(true);

        await vi.waitFor(() => {
          expect(deliver).toHaveBeenCalledWith(other);
        }, {
          timeout: 5000,
          interval: 50,
        });

        expect(deliver.mock.calls.filter(
          ([recipient]) => recipient === email,
        )).toHaveLength(1);

        expect(deliver).toHaveBeenCalledTimes(2);
      } finally {
        await worker.close();
        await queue.close();
      }
    }, 20000);
  },
);
