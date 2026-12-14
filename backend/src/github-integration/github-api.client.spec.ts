import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  GitHubApiClient,
  GitHubApiError,
  parseGitHubId,
  quoteGitHubIdNumbers,
  type GitHubFetch,
} from './github-api.client.js';

describe('GitHub API client security', () => {
  const request = vi.fn<GitHubFetch>();
  const client = new GitHubApiClient(request);
  const token = 'synthetic-secret-token';

  beforeEach(() => {
    request.mockReset();
  });

  it('preserves IDs beyond JavaScript safe integer range', () => {
    const value: unknown = JSON.parse(
      quoteGitHubIdNumbers(
        '{"id":9007199254740993,"account":{"id":9007199254740995}}',
      ),
    );

    expect(value).toEqual({
      id: '9007199254740993',
      account: { id: '9007199254740995' },
    });
  });

  it('preserves ordinary numbers and string contents', () => {
    const value: unknown = JSON.parse(
      quoteGitHubIdNumbers(
        '{"count":123,"name":"123","id":456}',
      ),
    );

    expect(value).toEqual({
      count: 123,
      name: '123',
      id: '456',
    });
  });

  it.each([
    '',
    '0',
    '01',
    '-1',
    '1.5',
    '1e6',
    '../user',
    '//evil.invalid',
    '123?redirect=true',
    '123456789012345678901',
    123,
    null,
  ])('rejects invalid GitHub ID: %j', (value) => {
    expect(() => parseGitHubId(value))
      .toThrow(GitHubApiError);
  });

  it('uses a fixed HTTPS origin and rejects redirects', async () => {
    request.mockResolvedValueOnce(
      new Response('{"id":123,"login":"qa-user"}'),
    );

    await expect(client.getAuthenticatedUser(token))
      .resolves.toEqual({
        id: '123',
        login: 'qa-user',
      });

    const [url, options] = request.mock.calls[0]!;

    expect((url instanceof URL ? url.href : null)).toBe('https://api.github.com/user');

    expect(options).toEqual(expect.objectContaining({
      redirect: 'error',
      signal: expect.any(AbortSignal),
    }));
  });

  it('rejects unsafe installation IDs before network access', async () => {
    await expect(
      client.getAppInstallation(token, '../user'),
    ).rejects.toBeInstanceOf(GitHubApiError);

    expect(request).not.toHaveBeenCalled();
  });

  it('rejects an unexpected redirect response', async () => {
    request.mockResolvedValueOnce(
      new Response(null, {
        status: 302,
        headers: {
          location: 'https://evil.invalid',
        },
      }),
    );

    await expect(client.getAuthenticatedUser(token))
      .rejects.toBeInstanceOf(GitHubApiError);

    expect(request).toHaveBeenCalledTimes(1);
  });

  it('redacts transport errors containing secrets', async () => {
    request.mockRejectedValueOnce(
      new Error(token),
    );

    await expect(client.getAuthenticatedUser(token))
      .rejects.toMatchObject({
        code: 'REQUEST_FAILED',
        message: 'GitHub API request failed',
      });
  });

  it('redacts response-stream failures', async () => {
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.error(new Error(token));
      },
    });

    request.mockResolvedValueOnce(new Response(body));

    await expect(client.getAuthenticatedUser(token))
      .rejects.toMatchObject({
        code: 'REQUEST_FAILED',
        message: 'GitHub API request failed',
      });
  });

  it('rejects malformed JSON responses', async () => {
    request.mockResolvedValueOnce(
      new Response('not-json'),
    );

    await expect(client.getAuthenticatedUser(token))
      .rejects.toMatchObject({
        code: 'INVALID_RESPONSE',
      });
  });

  it('rejects oversized declared response lengths', async () => {
    request.mockResolvedValueOnce(
      new Response('{}', {
        headers: {
          'content-length': '1048577',
        },
      }),
    );

    await expect(client.getAuthenticatedUser(token))
      .rejects.toMatchObject({
        code: 'INVALID_RESPONSE',
      });
  });

  it('rejects oversized bodies without content length', async () => {
    request.mockResolvedValueOnce(
      new Response('x'.repeat(1048577)),
    );

    await expect(client.getAuthenticatedUser(token))
      .rejects.toMatchObject({
        code: 'INVALID_RESPONSE',
      });
  });

  it('rejects dangerous permission-object keys', async () => {
    request.mockResolvedValueOnce(
      new Response(`{
        "id":1001,
        "app_id":2001,
        "account":{
          "id":3001,
          "login":"qa-user",
          "type":"User"
        },
        "repository_selection":"selected",
        "suspended_at":null,
        "permissions":{
          "__proto__":"read",
          "contents":"read"
        }
      }`),
    );

    await expect(client.getAppInstallation(token, '1001'))
      .rejects.toMatchObject({
        code: 'INVALID_RESPONSE',
      });
  });

  it('handles rate limiting without exposing provider bodies', async () => {
    request.mockResolvedValueOnce(
      new Response(token, {
        status: 429,
        headers: {
          'retry-after': '30',
        },
      }),
    );

    await expect(client.getAuthenticatedUser(token))
      .rejects.toMatchObject({
        code: 'RATE_LIMITED',
        retryAfterSeconds: 30,
        message: 'GitHub API rate limited',
      });
  });

  it('handles exhausted GitHub API quotas', async () => {
    request.mockResolvedValueOnce(
      new Response(token, {
        status: 403,
        headers: {
          'x-ratelimit-remaining': '0',
        },
      }),
    );

    await expect(client.getAuthenticatedUser(token))
      .rejects.toMatchObject({
        code: 'RATE_LIMITED',
      });
  });

  it('requests repository-scoped read-only installation tokens', async () => {
    request.mockResolvedValueOnce(
      new Response(JSON.stringify({
        token: 'synthetic-installation-token',
        expires_at: new Date(Date.now() + 60_000).toISOString(),
      })),
    );

    await client.createInstallationToken(
      token,
      '1001',
      ['4001', '4001', '4002'],
    );

    const [url, options] = request.mock.calls[0]!;

    expect((url instanceof URL ? url.href : null)).toBe(
      'https://api.github.com/app/installations/1001/access_tokens',
    );

    expect(options?.method).toBe('POST');

    expect(options?.body).toBe(
      '{"permissions":{"contents":"read","pull_requests":"read"},"repository_ids":[4001,4002]}',
    );
  });

  it('rejects an empty repository token scope', async () => {
    await expect(
      client.createInstallationToken(token, '1001', []),
    ).rejects.toBeInstanceOf(GitHubApiError);

    expect(request).not.toHaveBeenCalled();
  });

  it('rejects expired installation tokens', async () => {
    request.mockResolvedValueOnce(
      new Response(JSON.stringify({
        token: 'synthetic-installation-token',
        expires_at: '2000-01-01T00:00:00Z',
      })),
    );

    await expect(
      client.createInstallationToken(token, '1001', ['4001']),
    ).rejects.toMatchObject({
      code: 'INVALID_RESPONSE',
    });
  });
});
