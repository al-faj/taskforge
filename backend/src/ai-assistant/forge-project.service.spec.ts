import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Role } from '@prisma/client';
import type { Prisma } from '@prisma/client';
import type { PrismaService } from '../prisma/prisma.service.js';
import { assertAiAssistantAccess } from './ai-assistant-access.js';
import { assertAssistantProjectConsent, reserveAssistantProviderUnits } from './ai-assistant-policy.js';
import { readAssistantProjectMetrics } from './ai-assistant-metrics.js';
import { ForgeConversationProviderHttpError, generateForgeConversationAnswer } from './forge-conversation-answer.js';
import { ForgeConversationService } from './forge-conversation.service.js';

vi.mock('./ai-assistant-access.js', () => ({ assertAiAssistantAccess: vi.fn() }));
vi.mock('./ai-assistant-policy.js', () => ({ assertAssistantProjectConsent: vi.fn(), reserveAssistantProviderUnits: vi.fn() }));
vi.mock('./ai-assistant-metrics.js', () => ({ readAssistantProjectMetrics: vi.fn() }));
vi.mock('./forge-conversation-answer.js', async importOriginal => ({
  ...await importOriginal<typeof import('./forge-conversation-answer.js')>(),
  generateForgeConversationAnswer: vi.fn(),
}));

const input = { userId: 'user', organizationId: 'org', projectId: 'project', mode: 'SUMMARIZE', privacyAcknowledged: true };
const date = new Date('2026-12-14T10:00:00.000Z');
function setup() {
  const general = vi.fn().mockResolvedValue([{ id: 'message', parentId: null, content: 'QA pending', createdAt: date, updatedAt: date, author: { name: 'Alex' } }]);
  const tx = { project: { findFirstOrThrow: vi.fn().mockResolvedValue({ name: 'Project' }) },
    projectGeneralMessage: { findMany: general }, taskComment: { findMany: vi.fn().mockResolvedValue([]) },
    projectAnnouncement: { findMany: vi.fn().mockResolvedValue([]) }, task: { findMany: vi.fn().mockResolvedValue([]) } } as unknown as Prisma.TransactionClient;
  const transaction = vi.fn(async (callback: (client: Prisma.TransactionClient) => Promise<unknown>) => callback(tx));
  const prisma = { $transaction: transaction } as unknown as PrismaService;
  return { service: new ForgeConversationService(prisma), transaction, tx, general };
}

beforeEach(() => {
  vi.resetAllMocks();
  vi.stubEnv('AI_ASSISTANT_ENABLED', 'true');
  vi.stubEnv('AI_ASSISTANT_EXTERNAL_PROCESSING_APPROVED', 'true');
  vi.stubEnv('AI_ASSISTANT_GEMINI_API_KEY', 'synthetic_test_key_not_a_real_secret');
  vi.mocked(assertAiAssistantAccess).mockResolvedValue(Role.EMPLOYEE);
  vi.mocked(assertAssistantProjectConsent).mockResolvedValue('revision');
  vi.mocked(readAssistantProjectMetrics).mockResolvedValue({ total: 1, todo: 1, inProgress: 0, inReview: 0, completed: 0, overdue: 0, blocked: 0, completionPercentage: 0 });
  vi.mocked(generateForgeConversationAnswer).mockResolvedValue({ answer: 'QA pending', citedCommentIds: ['GENERAL_MESSAGE:message'], insufficientContext: false });
});
afterEach(() => vi.unstubAllEnvs());

describe('Forge project request boundaries', () => {
  it('requires explicit acknowledgement before reading project data', async () => {
    const { service, transaction } = setup();
    await expect(service.execute({ ...input, privacyAcknowledged: false })).rejects.toThrow('acknowledgement');
    expect(transaction).not.toHaveBeenCalled();
    expect(generateForgeConversationAnswer).not.toHaveBeenCalled();
  });
  it('does not read evidence or call the provider when project access is denied', async () => {
    const { service, general } = setup();
    vi.mocked(assertAiAssistantAccess).mockRejectedValueOnce(new Error('denied'));
    await expect(service.execute(input)).rejects.toThrow('denied');
    expect(general).not.toHaveBeenCalled();
    expect(generateForgeConversationAnswer).not.toHaveBeenCalled();
  });
  it('does not transfer evidence without project consent', async () => {
    const { service, general } = setup();
    vi.mocked(assertAssistantProjectConsent).mockRejectedValueOnce(new Error('consent denied'));
    await expect(service.execute(input)).rejects.toThrow('consent denied');
    expect(general).not.toHaveBeenCalled();
    expect(generateForgeConversationAnswer).not.toHaveBeenCalled();
  });
  it('reserves shared quota and maps only server-owned typed citations', async () => {
    const { service, tx, transaction } = setup();
    const result = await service.execute(input);
    expect(transaction).toHaveBeenCalledTimes(3);
    expect(assertAiAssistantAccess).toHaveBeenCalledWith(tx, 'user', 'org', 'project');
    expect(assertAssistantProjectConsent).toHaveBeenLastCalledWith(tx, 'org', 'project', 'revision');
    expect(reserveAssistantProviderUnits).toHaveBeenCalledWith(tx, 'user', 'org', 8);
    expect(generateForgeConversationAnswer).toHaveBeenCalledOnce();
    expect(result.citedCommentIds).toEqual([]);
    expect(result.citations).toEqual([{ kind: 'GENERAL_MESSAGE', sourceId: 'message', taskId: null, parentId: null, label: '# General' }]);
  });
  it('answers an exact completion question from current metrics without provider usage', async () => {
    const { service, transaction } = setup();
    const result = await service.execute({ ...input, mode: 'ASK', question: 'What is the current project completion percentage?' });
    expect(result.answer).toContain('0% by done-task count (0 of 1 live tasks');
    expect(result.citations).toEqual([{ kind: 'PROJECT_METRICS', sourceId: 'project', taskId: null, parentId: null, label: 'Current project task metrics' }]);
    expect(transaction).toHaveBeenCalledTimes(2);
    expect(reserveAssistantProviderUnits).not.toHaveBeenCalled();
    expect(generateForgeConversationAnswer).not.toHaveBeenCalled();
  });
  it('rejects revoked access before returning an exact completion answer', async () => {
    const { service } = setup();
    vi.mocked(assertAiAssistantAccess).mockResolvedValueOnce(Role.EMPLOYEE).mockRejectedValueOnce(new Error('denied'));
    await expect(service.execute({ ...input, mode: 'ASK', question: 'Project completion percentage' })).rejects.toThrow('denied');
    expect(generateForgeConversationAnswer).not.toHaveBeenCalled();
  });
  it('rejects changed evidence before the provider call', async () => {
    const { service, general } = setup();
    general.mockResolvedValueOnce([{ id: 'message', parentId: null, content: 'Original', createdAt: date, updatedAt: date, author: { name: 'Alex' } }]);
    await expect(service.execute(input)).rejects.toThrow('Discussion changed; ask again');
    expect(generateForgeConversationAnswer).not.toHaveBeenCalled();
  });
  it('does not call the provider when quota is exhausted', async () => {
    const { service } = setup();
    vi.mocked(reserveAssistantProviderUnits).mockRejectedValueOnce(new Error('quota exhausted'));
    await expect(service.execute(input)).rejects.toThrow('quota exhausted');
    expect(generateForgeConversationAnswer).not.toHaveBeenCalled();
  });
  it('does not return an answer if consent is revoked while Gemini is running', async () => {
    const { service } = setup();
    vi.mocked(generateForgeConversationAnswer).mockImplementationOnce(async () => {
      vi.mocked(assertAssistantProjectConsent).mockRejectedValueOnce(new Error('consent revoked'));
      return { answer: 'QA pending', citedCommentIds: ['GENERAL_MESSAGE:message'], insufficientContext: false };
    });
    await expect(service.execute(input)).rejects.toThrow('consent revoked');
  });
  it('does not return an answer after a cited message is deleted', async () => {
    const { service, general } = setup();
    vi.mocked(generateForgeConversationAnswer).mockImplementationOnce(async () => {
      general.mockResolvedValue([]);
      return { answer: 'QA pending', citedCommentIds: ['GENERAL_MESSAGE:message'], insufficientContext: false };
    });
    await expect(service.execute(input)).rejects.toThrow('Discussion changed; ask again');
  });
  it('retries one explicit 503 after fresh access, consent, evidence and quota checks', async () => {
    const { service, transaction } = setup();
    vi.mocked(generateForgeConversationAnswer).mockRejectedValueOnce(new ForgeConversationProviderHttpError(503));
    const result = await service.execute(input);
    expect(result.answer).toBe('QA pending');
    expect(generateForgeConversationAnswer).toHaveBeenCalledTimes(2);
    expect(reserveAssistantProviderUnits).toHaveBeenCalledTimes(2);
    expect(transaction).toHaveBeenCalledTimes(4);
    expect(vi.mocked(reserveAssistantProviderUnits).mock.invocationCallOrder[1]).toBeLessThan(vi.mocked(generateForgeConversationAnswer).mock.invocationCallOrder[1]!);
    const retryTimeout = vi.mocked(generateForgeConversationAnswer).mock.calls[1]?.[3];
    expect(retryTimeout).toBeGreaterThan(0);
    expect(retryTimeout).toBeLessThan(45_000);
  });
  it('stops after a second 503', async () => {
    const { service } = setup();
    vi.mocked(generateForgeConversationAnswer).mockRejectedValue(new ForgeConversationProviderHttpError(503));
    await expect(service.execute(input)).rejects.toThrow('AI assistant temporarily unavailable');
    expect(generateForgeConversationAnswer).toHaveBeenCalledTimes(2);
    expect(reserveAssistantProviderUnits).toHaveBeenCalledTimes(2);
  });
  it('does not retry a provider 429', async () => {
    const { service } = setup();
    vi.mocked(generateForgeConversationAnswer).mockRejectedValueOnce(new ForgeConversationProviderHttpError(429));
    await expect(service.execute(input)).rejects.toThrow('AI assistant temporarily unavailable');
    expect(generateForgeConversationAnswer).toHaveBeenCalledOnce();
    expect(reserveAssistantProviderUnits).toHaveBeenCalledOnce();
  });
  it('does not retry if consent is revoked after the first attempt', async () => {
    const { service } = setup();
    vi.mocked(generateForgeConversationAnswer).mockImplementationOnce(async () => {
      vi.mocked(assertAssistantProjectConsent).mockRejectedValueOnce(new Error('consent revoked'));
      throw new ForgeConversationProviderHttpError(503);
    });
    await expect(service.execute(input)).rejects.toThrow('consent revoked');
    expect(generateForgeConversationAnswer).toHaveBeenCalledOnce();
    expect(reserveAssistantProviderUnits).toHaveBeenCalledOnce();
  });
  it('does not retry if the second quota reservation is denied', async () => {
    const { service } = setup();
    vi.mocked(reserveAssistantProviderUnits).mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error('quota exhausted'));
    vi.mocked(generateForgeConversationAnswer).mockRejectedValueOnce(new ForgeConversationProviderHttpError(503));
    await expect(service.execute(input)).rejects.toThrow('quota exhausted');
    expect(generateForgeConversationAnswer).toHaveBeenCalledOnce();
  });
  it('does not retry when evidence changes after the first attempt', async () => {
    const { service, general } = setup();
    vi.mocked(generateForgeConversationAnswer).mockImplementationOnce(async () => {
      general.mockResolvedValue([]);
      throw new ForgeConversationProviderHttpError(503);
    });
    await expect(service.execute(input)).rejects.toThrow('Discussion changed; ask again');
    expect(generateForgeConversationAnswer).toHaveBeenCalledOnce();
  });
});
