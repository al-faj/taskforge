import { describe, expect, it, vi } from 'vitest';
import { AiPlanningJobAction } from '@prisma/client';
import { AiPlanningProcessorService } from './ai-planning-processor.service.js';

const claim = {
  id: '11111111-1111-4111-8111-111111111111',
  organizationId: '22222222-2222-4222-8222-222222222222',
  action: AiPlanningJobAction.GENERATE,
  requirements: 'synthetic',
  instruction: null,
  baseDocument: { schemaVersion: 1 as const, tasks: [], dependencies: [] },
  fencingToken: 1,
  leaseOwner: 'lease',
};

function callProvider(provider: { execute: ReturnType<typeof vi.fn> }) {
  const processor = new AiPlanningProcessorService(
    {} as never,
    {} as never,
    provider,
  );
  return (
    processor as unknown as {
      callProvider(
        value: typeof claim,
      ): Promise<{ ok: boolean; errorCode?: string }>;
    }
  ).callProvider(claim);
}

describe('AiPlanningProcessorService provider boundary', () => {
  it('rejects an invalid provider document before version persistence', async () => {
    const provider = {
      execute: vi.fn().mockResolvedValue({
        document: { schemaVersion: 1, tasks: 'not-an-array', dependencies: [] },
        model: 'test-model',
        inputTokens: 1,
        outputTokens: 1,
      }),
    };

    await expect(callProvider(provider)).resolves.toEqual({
      ok: false,
      errorCode: 'PROVIDER_OUTPUT_INVALID',
    });
  });

  it('rejects unbounded token accounting', async () => {
    const provider = {
      execute: vi.fn().mockResolvedValue({
        document: claim.baseDocument,
        model: 'test-model',
        inputTokens: 1_000_001,
        outputTokens: 1,
      }),
    };

    await expect(callProvider(provider)).resolves.toEqual({
      ok: false,
      errorCode: 'PROVIDER_OUTPUT_INVALID',
    });
  });
});
