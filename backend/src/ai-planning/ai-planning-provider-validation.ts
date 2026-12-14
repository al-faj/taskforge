import { BadRequestException } from '@nestjs/common';
import { AiPlanningJobAction } from '@prisma/client';
import { isDeepStrictEqual } from 'node:util';
import { AI_N8N_MAX_BODY_BYTES } from './ai-planning.constants.js';
import type { AiProviderInput } from './ai-planning-provider.js';
import {
  validatePlannerDocument,
  validateRequirements,
  validateRefinementInstruction,
  type PlannerDocument,
} from './planner-document.js';

const GENERAL_PROVIDER_CONTEXT_BYTES = 12 * 1024;

function invalid(): never {
  throw new BadRequestException('Invalid AI planning provider input');
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' &&
    value !== null &&
    !Array.isArray(value);
}

export function validateProviderInput(value: unknown): AiProviderInput {
  if (!isRecord(value)) invalid();

  const expected = [
    'action',
    'requirements',
    'instruction',
    'baseDocument',
  ];

  if (
    Object.keys(value).length !== expected.length ||
    !expected.every((key) => Object.hasOwn(value, key))
  ) invalid();

  if (
    typeof value.action !== 'string' ||
    !Object.values(AiPlanningJobAction).includes(
      value.action as AiPlanningJobAction,
    )
  ) invalid();

  const action = value.action as AiPlanningJobAction;

  if (typeof value.requirements !== 'string') invalid();

  const requirements = validateRequirements(value.requirements);

  let instruction: string | null = null;

  if (value.instruction !== null) {
    if (typeof value.instruction !== 'string') invalid();
    instruction = validateRefinementInstruction(value.instruction);
  }

  if (
    action !== AiPlanningJobAction.GENERATE &&
    instruction === null
  ) invalid();

  if (!isRecord(value.baseDocument)) invalid();

  const baseDocument = validatePlannerDocument(value.baseDocument);

  if (
    action === AiPlanningJobAction.GENERATE &&
    baseDocument.tasks.length !== 0
  ) invalid();

  if (
    action !== AiPlanningJobAction.GENERATE &&
    baseDocument.tasks.length === 0
  ) invalid();

  const input: AiProviderInput = {
    action,
    requirements,
    instruction,
    baseDocument,
  };

  if (
    Buffer.byteLength(JSON.stringify(input), 'utf8') >
    Math.min(AI_N8N_MAX_BODY_BYTES, GENERAL_PROVIDER_CONTEXT_BYTES)
  ) {
    throw new BadRequestException(
      'Planning context exceeds the AI provider size limit',
    );
  }

  return input;
}

export function validateProviderDocument(
  action: AiPlanningJobAction,
  base: PlannerDocument,
  result: unknown,
): PlannerDocument {
  const document = validatePlannerDocument(result);

  if (document.tasks.length === 0) {
    throw new BadRequestException(
      'AI provider returned an empty plan',
    );
  }

  if (action !== AiPlanningJobAction.ADD) return document;

  const previous = validatePlannerDocument(base);

  const nextTasks = new Map(
    document.tasks.map((task) => [task.ref, task]),
  );

  for (const task of previous.tasks) {
    const next = nextTasks.get(task.ref);

    if (!next || !isDeepStrictEqual(task, next)) {
      throw new BadRequestException(
        'ADD action cannot remove or modify existing tasks',
      );
    }
  }

  for (const edge of previous.dependencies) {
    if (!document.dependencies.some((next) =>
      next.taskRef === edge.taskRef &&
      next.blockingTaskRef === edge.blockingTaskRef
    )) {
      throw new BadRequestException(
        'ADD action cannot remove existing dependencies',
      );
    }
  }

  if (document.tasks.length <= previous.tasks.length) {
    throw new BadRequestException(
      'ADD action must include at least one new root task',
    );
  }

  return document;
}
