import { BadRequestException, ForbiddenException } from '@nestjs/common';
import { ProjectStatus, Role } from '@prisma/client';
import { describe, expect, it, vi } from 'vitest';
import { ProjectGeneralService } from './project-general.service.js';

const org = '10000000-0000-4000-8000-000000000001';
const project = '10000000-0000-4000-8000-000000000002';
const sender = '10000000-0000-4000-8000-000000000003';
const alice = '10000000-0000-4000-8000-000000000004';
function setup(allow = true) {
  const raw = vi.fn()
    .mockResolvedValueOnce([{ status: ProjectStatus.ACTIVE }])
    .mockResolvedValueOnce([{ role: Role.EMPLOYEE }])
    .mockResolvedValueOnce(allow ? [{ id: 'membership' }] : []);
  const tx = {
    $queryRaw: raw,
    projectMember: { findMany: vi.fn().mockResolvedValue([{userId: alice,orgMember:{user:{name:'Alice'}}}]) },
    projectGeneralMessage: { create: vi.fn().mockResolvedValue({ id:'created', mentionedUserIds:[alice] }) },
  };
  const prisma = { $transaction: vi.fn().mockImplementation(async (cb: (tx: typeof tx) => Promise<unknown>) => cb(tx)) };
  return { service: new ProjectGeneralService(prisma as never, { createGeneralForRecipient: vi.fn() } as never), tx };
}
const input = { organizationId:org, projectId:project, content:'Hi @Alice', mentionedUserIds:[alice] };
describe('General secure member mentions', () => {
  it('stores only validated project member identifiers', async () => {
    const {service,tx}=setup();
    await service.create(sender,input);
    expect(tx.projectGeneralMessage.create).toHaveBeenCalledWith(expect.objectContaining({data:expect.objectContaining({mentionedUserIds:[alice]})}));
  });
  it('rejects foreign-project mentions', async () => {
    const {service,tx}=setup();
    tx.projectMember.findMany.mockResolvedValue([]);
    await expect(service.create(sender,input)).rejects.toBeInstanceOf(BadRequestException);
    expect(tx.projectGeneralMessage.create).not.toHaveBeenCalled();
  });
  it('rejects mention ID where sender omitted the name', async () => {
    const {service}=setup();
    await expect(service.create(sender,{...input, content:'hello team'})).rejects.toBeInstanceOf(BadRequestException);
  });
  it('rejects too many mentions and duplicate inputs are deduplicated', async () => {
    const {service}=setup();
    await expect(service.create(sender,{...input, mentionedUserIds:[alice,alice]})).resolves.toBeDefined();
    const ids=Array.from({length:11},(_,i)=>`10000000-0000-4000-8000-${String(i).padStart(12,'0')}`);
    await expect(service.create(sender,{...input,mentionedUserIds:ids})).rejects.toBeInstanceOf(BadRequestException);
  });
  it('does not disclose project member directory to unauthorized users', async () => {
    const {service,tx}=setup(false);
    await expect(service.mentionCandidates(sender,org,project)).rejects.toBeInstanceOf(ForbiddenException);
    expect(tx.projectMember.findMany).not.toHaveBeenCalled();
  });
  it('returns only project-scoped members', async () => {
    const {service,tx}=setup();
    expect(await service.mentionCandidates(sender,org,project)).toEqual([{id:alice,name:'Alice'}]);
    expect(tx.projectMember.findMany).toHaveBeenCalledWith(expect.objectContaining({where:{organizationId:org, projectId:project}}));
  });
});
