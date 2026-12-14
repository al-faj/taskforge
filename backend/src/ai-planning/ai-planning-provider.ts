import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { AiPlanningJobAction, TaskPriority } from '@prisma/client';
import { createHash } from 'node:crypto';
import {
  AI_N8N_MAX_RESPONSE_BYTES,
  AI_N8N_MODEL,
  AI_N8N_WEBHOOK_PATH,
  isN8nEnabled,
  AI_PROVIDER_INPUT_TOKEN_RESERVATION,
  AI_PROVIDER_MAX_OUTPUT_TOKENS,
  AI_PROVIDER_REQUEST_TIMEOUT_MS,
} from './ai-planning.constants.js';
import {
  assertConfiguredProviderInput,
  createSignedEnvelope,
} from './ai-planning-webhook-security.js';
import type { PlannerDocument } from './planner-document.js';
import {
  postPinnedN8nJson,
  validateProductionN8nUrl,
} from './ai-planning-endpoint-security.js';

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
  execute(
    input: AiProviderInput,
    signal: AbortSignal,
    jobId?: string,
  ): Promise<AiProviderResult>;
}

export const AI_PLANNING_PROVIDER = Symbol('AI_PLANNING_PROVIDER');

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function hasExactKeys(
  value: Record<string, unknown>,
  expected: readonly string[],
) {
  const keys = Object.keys(value).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  const sortedExpected = [...expected].sort((a, b) =>
    a < b ? -1 : a > b ? 1 : 0,
  );
  return (
    keys.length === sortedExpected.length &&
    keys.every((key, index) => key === sortedExpected[index])
  );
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

@Injectable()
export class DisabledAiPlanningProvider implements AiPlanningProvider {
  execute(): Promise<AiProviderResult> {
    return Promise.reject(new Error('AI Project Planner is disabled'));
  }
}

async function readBoundedJson(response: Response): Promise<unknown> {
  const contentType = response.headers
    .get('content-type')
    ?.split(';', 1)[0]
    ?.trim();
  const declaredLength = Number(response.headers.get('content-length'));
  if (
    contentType !== 'application/json' ||
    (Number.isFinite(declaredLength) &&
      declaredLength > AI_N8N_MAX_RESPONSE_BYTES) ||
    !response.body
  ) {
    throw new Error('Invalid AI provider response');
  }
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let length = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    length += value.byteLength;
    if (length > AI_N8N_MAX_RESPONSE_BYTES) {
      await reader.cancel();
      throw new Error('Invalid AI provider response');
    }
    chunks.push(value);
  }
  const body = Buffer.concat(chunks, length).toString('utf8');
  try {
    return JSON.parse(body) as unknown;
  } catch {
    throw new Error('Invalid AI provider response');
  }
}

@Injectable()
export class N8nAiPlanningProvider implements AiPlanningProvider {
  constructor(private readonly config: ConfigService) {}

  async execute(
    input: AiProviderInput,
    signal: AbortSignal,
    jobId?: string,
  ): Promise<AiProviderResult> {
    const generalPlanning =
      this.config.get<string>('AI_N8N_GENERAL_PLANNING') === 'true';

    assertConfiguredProviderInput(input, generalPlanning);
    if (
      !isN8nEnabled(
        this.config.get<string>('AI_PLANNER_PROVIDER'),
        this.config.get<string>('NODE_ENV'),
        this.config.get<string>('AI_N8N_PRODUCTION_ENABLED'),
      )
    ) {
      throw new Error('AI provider is disabled');
    }
    if (
      !jobId ||
      !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(
        jobId,
      )
    ) {
      throw new Error('AI provider job is invalid');
    }
    if (signal.aborted) throw new Error('AI provider request aborted');
    const webhookUrl = this.config.get<string>('AI_N8N_WEBHOOK_URL');
    const secret = this.config.get<string>('AI_N8N_HMAC_SECRET');
    const webhookAuth = this.config.get<string>('AI_N8N_WEBHOOK_AUTH_SECRET');
    if (!webhookUrl || !secret || !webhookAuth)
      throw new Error('AI provider is not configured');
    const environment = this.config.get<string>('NODE_ENV');
    let url: URL;
    if (environment === 'production') {
      const origins = this.config.get<string>(
        'AI_N8N_WEBHOOK_ORIGIN_ALLOWLIST',
      );
      if (!origins) throw new Error('AI provider is not configured');
      try {
        url = validateProductionN8nUrl(webhookUrl, origins);
      } catch {
        throw new Error('AI provider is not configured');
      }
    } else {
      url = new URL(webhookUrl);
      if (
        url.protocol !== 'http:' ||
        url.hostname !== '127.0.0.1' ||
        url.port !== '5679' ||
        url.pathname !== AI_N8N_WEBHOOK_PATH ||
        url.search ||
        url.hash ||
        url.username ||
        url.password
      ) {
        throw new Error('AI provider is not configured');
      }
    }
    const envelope = createSignedEnvelope(
      input,
      secret,
      Date.now(),
      jobId.replaceAll('-', ''),
      generalPlanning,
    );
    const timeoutSignal = AbortSignal.timeout(AI_PROVIDER_REQUEST_TIMEOUT_MS);
    const requestHeaders = {
      accept: 'application/json',
      'content-type': 'application/json',
      'x-taskforge-webhook-auth': webhookAuth,
    };
    const body = JSON.stringify(envelope);
    const combinedSignal = AbortSignal.any([signal, timeoutSignal]);
    let value: unknown;
    if (environment === 'production') {
      const originAllowlist = this.config.getOrThrow<string>(
        'AI_N8N_WEBHOOK_ORIGIN_ALLOWLIST',
      );
      const ipAllowlist = this.config.getOrThrow<string>(
        'AI_N8N_WEBHOOK_IP_ALLOWLIST',
      );
      value = await postPinnedN8nJson({
        url,
        originAllowlist,
        ipAllowlist,
        headers: requestHeaders,
        body,
        signal: combinedSignal,
      });
    } else {
      const response = await fetch(url, {
        method: 'POST',
        headers: requestHeaders,
        body,
        redirect: 'error',
        signal: combinedSignal,
      });
      if (!response.ok) throw new Error('AI provider request failed');
      value = await readBoundedJson(response);
    }
    if (
      !isRecord(value) ||
      !hasExactKeys(value, [
        'document',
        'model',
        'inputTokens',
        'outputTokens',
      ]) ||
      value.model !== AI_N8N_MODEL ||
      !Number.isInteger(value.inputTokens) ||
      (value.inputTokens as number) < 0 ||
      (value.inputTokens as number) > AI_PROVIDER_INPUT_TOKEN_RESERVATION ||
      !Number.isInteger(value.outputTokens) ||
      (value.outputTokens as number) < 0 ||
      (value.outputTokens as number) > AI_PROVIDER_MAX_OUTPUT_TOKENS
    ) {
      throw new Error('Invalid AI provider response');
    }
    return value as AiProviderResult;
  }
}

export function selectAiPlanningProvider(
  config: ConfigService,
  disabled: DisabledAiPlanningProvider,
  mock: MockAiPlanningProvider,
  n8n: N8nAiPlanningProvider,
): AiPlanningProvider {
  const mode = config.get<string>('AI_PLANNER_PROVIDER') ?? 'disabled';
  const environment = config.get<string>('NODE_ENV');
  if (mode === 'mock' && environment !== 'production') return mock;
  if (
    isN8nEnabled(
      mode,
      environment,
      config.get<string>('AI_N8N_PRODUCTION_ENABLED'),
    )
  )
    return n8n;
  return disabled;
}
