import { describe, expect, it } from 'vitest';
import { AiPlanningJobAction } from '@prisma/client';
import { ConfigService } from '@nestjs/config';
import { afterEach, vi } from 'vitest';
import {
  DisabledAiPlanningProvider,
  MockAiPlanningProvider,
  N8nAiPlanningProvider,
  selectAiPlanningProvider,
} from './ai-planning-provider.js';
import {
  AI_N8N_MODEL,
  AI_SYNTHETIC_REQUIREMENT,
} from './ai-planning.constants.js';
import {
  emptyPlannerDocument,
  validatePlannerDocument,
} from './planner-document.js';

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

describe('Phase 4 AI planning providers', () => {
  const secret = 'local-webhook-secret-with-32-characters';
  const config = new ConfigService({
    AI_N8N_WEBHOOK_URL: 'http://127.0.0.1:5679/webhook/taskforge-ai',
    AI_N8N_HMAC_SECRET: secret,
    AI_PLANNER_PROVIDER: 'n8n',
    NODE_ENV: 'test',
    AI_N8N_WEBHOOK_AUTH_SECRET: 'w'.repeat(32),
  });
  const jobId = '11111111-1111-4111-8111-111111111111';
  const input = {
    action: AiPlanningJobAction.GENERATE,
    requirements: AI_SYNTHETIC_REQUIREMENT,
    instruction: null,
    baseDocument: emptyPlannerDocument(),
  };

  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it('keeps disabled and mock provider selection explicit', async () => {
    const disabled = new DisabledAiPlanningProvider();
    const mock = new MockAiPlanningProvider();
    const n8n = new N8nAiPlanningProvider(config);

    expect(
      selectAiPlanningProvider(
        new ConfigService({ AI_PLANNER_PROVIDER: 'disabled' }),
        disabled,
        mock,
        n8n,
      ),
    ).toBe(disabled);
    expect(
      selectAiPlanningProvider(
        new ConfigService({ AI_PLANNER_PROVIDER: 'mock' }),
        disabled,
        mock,
        n8n,
      ),
    ).toBe(mock);
    await expect(disabled.execute()).rejects.toThrow('disabled');
    expect(
      selectAiPlanningProvider(
        new ConfigService({
          AI_PLANNER_PROVIDER: 'mock',
          NODE_ENV: 'production',
        }),
        disabled,
        mock,
        n8n,
      ),
    ).toBe(disabled);
    expect(
      selectAiPlanningProvider(
        new ConfigService({
          AI_PLANNER_PROVIDER: 'n8n',
          NODE_ENV: 'production',
          AI_N8N_PRODUCTION_ENABLED: 'false',
        }),
        disabled,
        mock,
        n8n,
      ),
    ).toBe(disabled);
    expect(
      selectAiPlanningProvider(
        new ConfigService({
          AI_PLANNER_PROVIDER: 'n8n',
          NODE_ENV: 'production',
          AI_N8N_PRODUCTION_ENABLED: 'true',
        }),
        disabled,
        mock,
        n8n,
      ),
    ).toBe(n8n);
  });

  it('posts a signed envelope and accepts only the contracted response model', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(
        JSON.stringify({
          document: emptyPlannerDocument(),
          model: AI_N8N_MODEL,
          inputTokens: 123,
          outputTokens: 456,
        }),
        { headers: { 'content-type': 'application/json' } },
      ),
    );
    const provider = new N8nAiPlanningProvider(config);

    await expect(
      provider.execute(input, new AbortController().signal, jobId),
    ).resolves.toMatchObject({ model: AI_N8N_MODEL, inputTokens: 123 });
    expect(fetchMock).toHaveBeenCalledOnce();
    const request = fetchMock.mock.calls[0]![1]!;
    expect(request).toMatchObject({ method: 'POST', redirect: 'error' });
    const envelope = JSON.parse(
      typeof request.body === 'string' ? request.body : '',
    ) as Record<string, string>;
    expect(envelope.timestamp).toMatch(/^\d{13}$/);
    expect(envelope.nonce).toBe(jobId.replaceAll('-', ''));
    expect(request.headers).toMatchObject({
      'x-taskforge-webhook-auth': 'w'.repeat(32),
    });
    expect(envelope.signature).toMatch(/^[0-9a-f]{64}$/);
  });

  it('rejects arbitrary customer data before making a request', async () => {
    const fetchMock = vi
      .spyOn(globalThis, 'fetch')
      .mockRejectedValue(new Error('Unexpected fetch'));
    const provider = new N8nAiPlanningProvider(config);

    await expect(
      provider.execute(
        { ...input, requirements: 'Plan a real customer migration' },
        new AbortController().signal,
      ),
    ).rejects.toThrow('approved synthetic demonstration');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('rejects invalid model output', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(
        JSON.stringify({
          document: emptyPlannerDocument(),
          model: 'unexpected-model',
          inputTokens: 1,
          outputTokens: 1,
        }),
        { headers: { 'content-type': 'application/json' } },
      ),
    );
    const provider = new N8nAiPlanningProvider(config);

    await expect(
      provider.execute(input, new AbortController().signal, jobId),
    ).rejects.toThrow('Invalid AI provider response');
  });

  it('aborts an n8n request at the 45 second HTTP timeout', async () => {
    const timeoutController = new AbortController();
    const timeout = vi
      .spyOn(AbortSignal, 'timeout')
      .mockReturnValue(timeoutController.signal);
    vi.spyOn(globalThis, 'fetch').mockImplementation(
      (_url, init) =>
        new Promise((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () =>
            reject(new Error('aborted')),
          );
        }),
    );
    const provider = new N8nAiPlanningProvider(config);
    const running = provider.execute(
      input,
      new AbortController().signal,
      jobId,
    );
    const rejected = expect(running).rejects.toThrow('aborted');
    timeoutController.abort();
    await rejected;
    expect(timeout).toHaveBeenCalledWith(45_000);
  });
});

describe('AI provider secure defaults', () => {
  it('defaults to disabled when provider configuration is absent', () => {
    vi.stubEnv('AI_PLANNER_PROVIDER', undefined);

    try {
      const config = new ConfigService({});
      const disabled = new DisabledAiPlanningProvider();
      const mock = new MockAiPlanningProvider();
      const n8n = new N8nAiPlanningProvider(config);

      expect(config.get('AI_PLANNER_PROVIDER')).toBeUndefined();
      expect(selectAiPlanningProvider(config, disabled, mock, n8n)).toBe(
        disabled,
      );
    } finally {
      vi.unstubAllEnvs();
    }
  });
});
