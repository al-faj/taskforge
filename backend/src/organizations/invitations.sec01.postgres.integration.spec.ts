import { randomUUID } from 'node:crypto';
import { ConfigService } from '@nestjs/config';
import { ConflictException, ForbiddenException } from '@nestjs/common';
import { PrismaClient, Role } from '@prisma/client';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { PrismaService } from '../prisma/prisma.service.js';
import type { EmailService } from '../email/email.service.js';
import { InvitationsService } from './invitations.service.js';

const url = process.env.TASKFORGE_SEC01_QA_DATABASE_URL;

describe.skipIf(!url)('SEC-01B invitation authorization PostgreSQL', () => {
  let db: PrismaClient;

  beforeAll(async () => {
    const endpoint = new URL(url!);
    if (endpoint.protocol !== 'postgresql:' || endpoint.hostname !== '127.0.0.1' ||
        endpoint.username !== 'tf_attachment_qa' || endpoint.pathname !== '/taskforge_attachment_qa' ||
        !endpoint.port || process.env.DATABASE_URL !== url) {
      throw new Error('Unsafe integration database');
    }
    db = new PrismaClient({ datasourceUrl: url });
    await db.$connect();
  }, 20_000);

  afterAll(async () => { await db?.$disconnect(); });

  async function fixture() {
    const user = () => db.user.create({ data: {
      name: 'Synthetic SEC invitation QA', email: `${randomUUID()}@example.invalid`,
      passwordHash: 'synthetic-not-a-login-hash',
    } });
    const [admin, second, outsider] = await Promise.all([user(), user(), user()]);
    const org = await db.organization.create({ data: {
      name: 'Synthetic SEC invitation QA', slug: `sec-invite-qa-${randomUUID()}`,
      members: { create: [
        { userId: admin.id, role: Role.ADMIN },
        { userId: second.id, role: Role.ADMIN },
      ] },
    } });
    const send = vi.fn().mockResolvedValue(undefined);
    const service = new InvitationsService(db as unknown as PrismaService,
      new ConfigService({ NODE_ENV: 'production', FRONTEND_URL: 'https://taskforge.example.invalid' }),
      { send } as unknown as EmailService);
    const input = { organizationId: org.id, email: `${randomUUID()}@example.invalid`, role: Role.ADMIN };
    const count = () => db.organizationInvitation.count({ where: { organizationId: org.id, email: input.email } });
    return { admin, second, outsider, org, service, send, input, count };
  }

  it('rejects invitation creation racing a committed admin demotion', async () => {
    const { admin, org, service, send, input, count } = await fixture();
    let result: Promise<unknown> | undefined;
    await db.$transaction(async tx => {
      await tx.organizationMember.update({
        where: { userId_organizationId: { userId: admin.id, organizationId: org.id } },
        data: { role: Role.EMPLOYEE },
      });
      result = service.inviteMember(admin.id, input).then(value => value, (error: unknown) => error);
      await new Promise(resolve => setTimeout(resolve, 150));
    });
    const outcome = await result;
    expect(outcome instanceof ForbiddenException || outcome instanceof ConflictException).toBe(true);
    expect(await count()).toBe(0);
    expect(send).not.toHaveBeenCalled();
  }, 20_000);

  it('allows exactly one active invite when two admins invite the same address', async () => {
    const { admin, second, service, send, input, count } = await fixture();
    const results = await Promise.allSettled([
      service.inviteMember(admin.id, input),
      service.inviteMember(second.id, input),
    ]);
    expect(results.filter(result => result.status === 'fulfilled')).toHaveLength(1);
    const rejected = results.find(result => result.status === 'rejected');
    expect(rejected?.reason).toBeInstanceOf(ConflictException);
    expect(await count()).toBe(1);
    expect(send).toHaveBeenCalledTimes(1);
  }, 20_000);

  it('rejects an outsider and permits an authorized invite without exposing its token in production', async () => {
    const { admin, outsider, service, send, input, count } = await fixture();
    await expect(service.inviteMember(outsider.id, input)).rejects.toBeInstanceOf(ForbiddenException);
    expect(await count()).toBe(0);
    expect(send).not.toHaveBeenCalled();
    await expect(service.inviteMember(admin.id, input)).resolves.toMatchObject({ inviteToken: null });
    expect(await count()).toBe(1);
    expect(send).toHaveBeenCalledTimes(1);
  }, 20_000);
});
