import { describe, expect, it } from 'vitest';
import { AiPlanningJobAction } from '@prisma/client';
import { MockAiPlanningProvider } from './ai-planning-provider.js';
import { emptyPlannerDocument, validatePlannerDocument } from './planner-document.js';

describe('MockAiPlanningProvider', () => {
  const provider = new MockAiPlanningProvider();
  const input = {
    action: AiPlanningJobAction.GENERATE,
    requirements: 'Build a deterministic project plan',
    instruction: null,
    baseDocument: emptyPlannerDocument(),
  };

  it('is deterministic and produces a strictly valid planner document', async () => {
    const first = await provider.execute(input, new AbortController().signal);
    const second = await provider.execute(input, new AbortController().signal);

    expect(first).toEqual(second);
    expect(validatePlannerDocument(first.document).tasks).toHaveLength(1);
    expect(first.model).toBe('taskforge-deterministic-mock-v1');
  });

  it('adds to a draft without mutating the supplied base version', async () => {
    const base = validatePlannerDocument(
      (await provider.execute(input, new AbortController().signal)).document,
    );
    const snapshot = structuredClone(base);
    const result = await provider.execute(
      {
        ...input,
        action: AiPlanningJobAction.ADD,
        instruction: 'Add another workstream',
        baseDocument: base,
      },
      new AbortController().signal,
    );

    expect(base).toEqual(snapshot);
    expect(validatePlannerDocument(result.document).tasks).toHaveLength(2);
  });

  it('does no work after cancellation', async () => {
    const controller = new AbortController();
    controller.abort();
    await expect(provider.execute(input, controller.signal)).rejects.toThrow(
      'AI provider request aborted',
    );
  });
});
