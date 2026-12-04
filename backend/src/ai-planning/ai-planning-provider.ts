import { Injectable } from '@nestjs/common';
import { AiPlanningJobAction, TaskPriority } from '@prisma/client';
import { createHash } from 'node:crypto';
import type { PlannerDocument } from './planner-document.js';

export type AiProviderInput = {
  action: AiPlanningJobAction;
  requirements: string;
  instruction: string | null;
  baseDocument: PlannerDocument;
};

export type AiProviderResult = {
  document: unknown;
  model: string;
  inputTokens: number;
  outputTokens: number;
};

export interface AiPlanningProvider {
  execute(input: AiProviderInput, signal: AbortSignal): Promise<AiProviderResult>;
}

function mockTask(seed: string) {
  return {
    ref: `ai-${seed.slice(0, 16)}`,
    title: `Project planning task ${seed.slice(0, 8)}`,
    description: null,
    priority: TaskPriority.MEDIUM,
    dueDate: null,
    checklist: [],
    subtasks: [],
  };
}

@Injectable()
export class MockAiPlanningProvider implements AiPlanningProvider {
  async execute(
    input: AiProviderInput,
    signal: AbortSignal,
  ): Promise<AiProviderResult> {
    if (signal.aborted) throw new Error('AI provider request aborted');
    const seed = createHash('sha256')
      .update(JSON.stringify(input))
      .digest('hex');
    const document = structuredClone(input.baseDocument);

    if (
      input.action === AiPlanningJobAction.GENERATE ||
      input.action === AiPlanningJobAction.REGENERATE
    ) {
      document.tasks = [mockTask(seed)];
      document.dependencies = [];
    } else if (input.action === AiPlanningJobAction.ADD) {
      if (document.tasks.length < 10) document.tasks.push(mockTask(seed));
    } else if (document.tasks.length === 0) {
      document.tasks.push(mockTask(seed));
    } else {
      document.tasks[0]!.title = `Improved planning task ${seed.slice(0, 8)}`;
    }

    const inputBytes = Buffer.byteLength(JSON.stringify(input), 'utf8');
    const outputBytes = Buffer.byteLength(JSON.stringify(document), 'utf8');
    return {
      document,
      model: 'taskforge-deterministic-mock-v1',
      inputTokens: Math.ceil(inputBytes / 4),
      outputTokens: Math.ceil(outputBytes / 4),
    };
  }
}
