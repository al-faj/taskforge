import { Inject, Injectable } from '@nestjs/common';

const GITHUB_API_ORIGIN = 'https://api.github.com';
const GITHUB_WEB_ORIGIN = 'https://github.com';
const API_VERSION = '2026-03-10';
const REQUEST_TIMEOUT_MS = 8_000;
const RESPONSE_LIMIT_BYTES = 1024 * 1024;
const MAX_PAGES = 10;
const PAGE_SIZE = 100;
const MAX_RATE_LIMIT_DELAY_SECONDS = 3_600;
const ID_KEYS = new Set([
  'id',
  'app_id',
  'target_id',
  'installation_id',
  'repository_id',
]);

export const GITHUB_FETCH = Symbol('GITHUB_FETCH');

export type GitHubFetch = typeof fetch;

export class GitHubApiError extends Error {
  constructor(
    readonly code:
      'INVALID_RESPONSE' | 'REQUEST_FAILED' | 'RATE_LIMITED' | 'REJECTED',
    readonly retryAfterSeconds?: number,
    readonly httpStatus?: number,
  ) {
    super(`GitHub API ${code.toLowerCase().replaceAll('_', ' ')}`);
    this.name = 'GitHubApiError';
  }
}

export interface GitHubUser {
  id: string;
  login: string;
}

export interface GitHubInstallationSnapshot {
  id: string;
  appId: string;
  account: { id: string; login: string; type: 'User' | 'Organization' };
  repositorySelection: 'all' | 'selected';
  permissions: Record<string, string>;
  suspendedAt: string | null;
}

export interface GitHubRepositorySnapshot {
  id: string;
  ownerLogin: string;
  name: string;
  defaultBranch: string | null;
  isPrivate: boolean;
  isArchived: boolean;
}

export interface GitHubOrganizationMembership {
  state: 'active' | 'pending';
  role: 'admin' | 'member';
}

export interface GitHubInstallationToken {
  token: string;
  expiresAt: Date;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function parseGitHubId(value: unknown): string {
  if (typeof value !== 'string' || !/^[1-9]\d{0,19}$/.test(value)) {
    throw new GitHubApiError('INVALID_RESPONSE');
  }
  return value;
}

function boundedString(value: unknown, maximum: number): string {
  if (
    typeof value !== 'string' ||
    value.length === 0 ||
    value.length > maximum ||
    Array.from(value).some((character) => {
      const code = character.charCodeAt(0);
      return code <= 31 || code === 127;
    })
  ) {
    throw new GitHubApiError('INVALID_RESPONSE');
  }
  return value;
}

/**
 * JSON.parse rounds large integers before a reviver runs. GitHub identifiers
 * are quoted in the raw JSON token stream first, while string contents remain
 * untouched, so IDs are retained exactly.
 */
export function quoteGitHubIdNumbers(input: string): string {
  let output = '';
  let index = 0;

  while (index < input.length) {
    if (input[index] !== '"') {
      output += input[index++];
      continue;
    }

    const start = index;
    index++;
    let escaped = false;
    while (index < input.length) {
      const character = input[index++];
      if (escaped) {
        escaped = false;
      } else if (character === '\\') {
        escaped = true;
      } else if (character === '"') {
        break;
      }
    }
    if (input[index - 1] !== '"') {
      throw new GitHubApiError('INVALID_RESPONSE');
    }

    const stringToken = input.slice(start, index);
    output += stringToken;

    let cursor = index;
    while (/\s/.test(input[cursor] ?? '')) cursor++;
    if (input[cursor] !== ':') continue;

    let key: unknown;
    try {
      key = JSON.parse(stringToken) as unknown;
    } catch {
      throw new GitHubApiError('INVALID_RESPONSE');
    }
    if (typeof key !== 'string' || !ID_KEYS.has(key)) continue;

    cursor++;
    while (/\s/.test(input[cursor] ?? '')) cursor++;
    const numberStart = cursor;
    while (/\d/.test(input[cursor] ?? '')) cursor++;
    if (cursor === numberStart) continue;
    const next = input[cursor];
    if (next !== ',' && next !== '}' && !/\s/.test(next ?? '')) continue;

    output += input.slice(index, numberStart);
    output += `"${input.slice(numberStart, cursor)}"`;
    index = cursor;
  }

  return output;
}

async function readBoundedJson(response: Response): Promise<unknown> {
  const declared = response.headers.get('content-length');
  if (
    declared !== null &&
    (!/^\d+$/.test(declared) || Number(declared) > RESPONSE_LIMIT_BYTES)
  ) {
    throw new GitHubApiError('INVALID_RESPONSE');
  }
  if (!response.body) throw new GitHubApiError('INVALID_RESPONSE');

  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > RESPONSE_LIMIT_BYTES) {
      await reader.cancel();
      throw new GitHubApiError('INVALID_RESPONSE');
    }
    chunks.push(value);
  }

  try {
    const text = Buffer.concat(chunks, total).toString('utf8');
    return JSON.parse(quoteGitHubIdNumbers(text)) as unknown;
  } catch (error) {
    if (error instanceof GitHubApiError) throw error;
    throw new GitHubApiError('INVALID_RESPONSE');
  }
}

function parseRetryAfter(response: Response): number | undefined {
  const retryAfter = response.headers.get('retry-after');
  if (retryAfter && /^\d+$/.test(retryAfter)) {
    const seconds = Number(retryAfter);
    if (seconds <= MAX_RATE_LIMIT_DELAY_SECONDS) return seconds;
  }
  const reset = response.headers.get('x-ratelimit-reset');
  if (reset && /^\d+$/.test(reset)) {
    const seconds = Math.max(1, Number(reset) - Math.floor(Date.now() / 1000));
    if (seconds <= MAX_RATE_LIMIT_DELAY_SECONDS) return seconds;
  }
  return undefined;
}

function validatePermissions(value: unknown): Record<string, string> {
  if (!isRecord(value)) throw new GitHubApiError('INVALID_RESPONSE');
  const permissions: Record<string, string> = {};
  for (const [key, access] of Object.entries(value)) {
    if (!/^[a-z_]{1,64}$/.test(key) || typeof access !== 'string') {
      throw new GitHubApiError('INVALID_RESPONSE');
    }
    if (
      key === '__proto__' ||
      key === 'constructor' ||
      key === 'prototype'
    ) {
      throw new GitHubApiError('INVALID_RESPONSE');
    }
    permissions[key] = access;
  }
  return permissions;
}

function validateInstallation(value: unknown): GitHubInstallationSnapshot {
  if (!isRecord(value) || !isRecord(value.account)) {
    throw new GitHubApiError('INVALID_RESPONSE');
  }
  const type = value.account.type;
  const selection = value.repository_selection;
  if (
    (type !== 'User' && type !== 'Organization') ||
    (selection !== 'all' && selection !== 'selected') ||
    (value.suspended_at !== null && typeof value.suspended_at !== 'string')
  ) {
    throw new GitHubApiError('INVALID_RESPONSE');
  }
  return {
    id: parseGitHubId(value.id),
    appId: parseGitHubId(value.app_id),
    account: {
      id: parseGitHubId(value.account.id),
      login: boundedString(value.account.login, 100),
      type,
    },
    repositorySelection: selection,
    permissions: validatePermissions(value.permissions),
    suspendedAt: value.suspended_at,
  };
}

function validateRepository(value: unknown): GitHubRepositorySnapshot {
  if (!isRecord(value) || !isRecord(value.owner)) {
    throw new GitHubApiError('INVALID_RESPONSE');
  }
  if (
    typeof value.private !== 'boolean' ||
    typeof value.archived !== 'boolean' ||
    (value.default_branch !== null && typeof value.default_branch !== 'string')
  ) {
    throw new GitHubApiError('INVALID_RESPONSE');
  }
  return {
    id: parseGitHubId(value.id),
    ownerLogin: boundedString(value.owner.login, 100),
    name: boundedString(value.name, 100),
    defaultBranch:
      value.default_branch === null
        ? null
        : boundedString(value.default_branch, 255),
    isPrivate: value.private,
    isArchived: value.archived,
  };
}

@Injectable()
export class GitHubApiClient {
  constructor(@Inject(GITHUB_FETCH) private readonly request: GitHubFetch) {}

  async exchangeUserCode(input: {
    clientId: string;
    clientSecret: string;
    code: string;
    codeVerifier: string;
    redirectUri: string;
  }): Promise<string> {
    const body = new URLSearchParams({
      client_id: input.clientId,
      client_secret: input.clientSecret,
      code: input.code,
      code_verifier: input.codeVerifier,
      redirect_uri: input.redirectUri,
    });
    const value = await this.fetchJson(
      new URL('/login/oauth/access_token', GITHUB_WEB_ORIGIN),
      {
        method: 'POST',
        headers: {
          accept: 'application/json',
          'content-type': 'application/x-www-form-urlencoded',
        },
        body: body.toString(),
      },
    );
    if (!isRecord(value)) throw new GitHubApiError('INVALID_RESPONSE');
    const token = boundedString(value.access_token, 1024);
    if (/\s/.test(token) || value.token_type !== 'bearer') {
      throw new GitHubApiError('INVALID_RESPONSE');
    }
    return token;
  }

  async getAuthenticatedUser(token: string): Promise<GitHubUser> {
    const value = await this.api('/user', token);
    if (!isRecord(value)) throw new GitHubApiError('INVALID_RESPONSE');
    return {
      id: parseGitHubId(value.id),
      login: boundedString(value.login, 100),
    };
  }

  async findUserInstallation(
    token: string,
    installationId: string,
  ): Promise<GitHubInstallationSnapshot | null> {
    parseGitHubId(installationId);
    for (let page = 1; page <= MAX_PAGES; page++) {
      const value = await this.api(
        `/user/installations?per_page=${PAGE_SIZE}&page=${page}`,
        token,
      );
      if (!isRecord(value) || !Array.isArray(value.installations)) {
        throw new GitHubApiError('INVALID_RESPONSE');
      }
      const installations = value.installations.map(validateInstallation);
      const match = installations.find((item) => item.id === installationId);
      if (match) return match;
      if (installations.length < PAGE_SIZE) return null;
    }
    throw new GitHubApiError('INVALID_RESPONSE');
  }

  async listUserInstallationRepositories(
    token: string,
    installationId: string,
  ): Promise<GitHubRepositorySnapshot[]> {
    parseGitHubId(installationId);
    return this.paginatedRepositories(
      `/user/installations/${installationId}/repositories`,
      token,
    );
  }

  async getOrganizationMembership(
    token: string,
    organizationLogin: string,
  ): Promise<GitHubOrganizationMembership> {
    if (
      !/^[A-Za-z0-9](?:[A-Za-z0-9-]{0,98}[A-Za-z0-9])?$/.test(organizationLogin)
    ) {
      throw new GitHubApiError('INVALID_RESPONSE');
    }
    const value = await this.api(
      `/user/memberships/orgs/${encodeURIComponent(organizationLogin)}`,
      token,
    );
    if (
      !isRecord(value) ||
      (value.state !== 'active' && value.state !== 'pending') ||
      (value.role !== 'admin' && value.role !== 'member')
    ) {
      throw new GitHubApiError('INVALID_RESPONSE');
    }
    return { state: value.state, role: value.role };
  }

  async getAppInstallation(
    appJwt: string,
    installationId: string,
  ): Promise<GitHubInstallationSnapshot> {
    parseGitHubId(installationId);
    return validateInstallation(
      await this.api(`/app/installations/${installationId}`, appJwt),
    );
  }

  async createInstallationToken(
    appJwt: string,
    installationId: string,
    repositoryIds?: readonly string[],
  ): Promise<GitHubInstallationToken> {
    parseGitHubId(installationId);
    if (
      repositoryIds &&
      (repositoryIds.length === 0 || repositoryIds.length > 500)
    ) {
      throw new GitHubApiError('INVALID_RESPONSE');
    }
    const uniqueIds = repositoryIds ? [...new Set(repositoryIds)] : undefined;
    uniqueIds?.forEach(parseGitHubId);
    const repositoryJson = uniqueIds
      ? `,"repository_ids":[${uniqueIds.join(',')}]`
      : '';
    const body = `{"permissions":{"contents":"read","pull_requests":"read"}${repositoryJson}}`;
    const value = await this.api(
      `/app/installations/${installationId}/access_tokens`,
      appJwt,
      { method: 'POST', body },
    );
    if (!isRecord(value)) throw new GitHubApiError('INVALID_RESPONSE');
    const token = boundedString(value.token, 1024);
    const expiresAt = new Date(boundedString(value.expires_at, 64));
    if (
      /\s/.test(token) ||
      !Number.isFinite(expiresAt.getTime()) ||
      expiresAt <= new Date()
    ) {
      throw new GitHubApiError('INVALID_RESPONSE');
    }
    return { token, expiresAt };
  }

  async listInstallationRepositories(
    installationToken: string,
  ): Promise<GitHubRepositorySnapshot[]> {
    return this.paginatedRepositories(
      '/installation/repositories',
      installationToken,
    );
  }

  private async paginatedRepositories(
    path: string,
    token: string,
  ): Promise<GitHubRepositorySnapshot[]> {
    const repositories: GitHubRepositorySnapshot[] = [];
    for (let page = 1; page <= MAX_PAGES; page++) {
      const separator = path.includes('?') ? '&' : '?';
      const value = await this.api(
        `${path}${separator}per_page=${PAGE_SIZE}&page=${page}`,
        token,
      );
      if (!isRecord(value) || !Array.isArray(value.repositories)) {
        throw new GitHubApiError('INVALID_RESPONSE');
      }
      const pageRows = value.repositories.map(validateRepository);
      repositories.push(...pageRows);
      if (pageRows.length < PAGE_SIZE) return repositories;
    }
    throw new GitHubApiError('INVALID_RESPONSE');
  }

  private api(
    path: string,
    token: string,
    init: { method?: 'GET' | 'POST'; body?: string } = {},
  ): Promise<unknown> {
    if (
      !path.startsWith('/') ||
      path.startsWith('//') ||
      path.includes('\\') ||
      path.includes('#')
    ) {
      return Promise.reject(new GitHubApiError('REQUEST_FAILED'));
    }
    const url = new URL(path, GITHUB_API_ORIGIN);
    if (url.origin !== GITHUB_API_ORIGIN) {
      return Promise.reject(new GitHubApiError('REQUEST_FAILED'));
    }
    return this.fetchJson(url, {
      method: init.method ?? 'GET',
      headers: {
        accept: 'application/vnd.github+json',
        authorization: `Bearer ${token}`,
        'x-github-api-version': API_VERSION,
        ...(init.body ? { 'content-type': 'application/json' } : {}),
      },
      ...(init.body ? { body: init.body } : {}),
    });
  }

  private async fetchJson(url: URL, init: RequestInit): Promise<unknown> {
    let response: Response;
    try {
      response = await this.request(url, {
        ...init,
        redirect: 'error',
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
    } catch {
      throw new GitHubApiError('REQUEST_FAILED');
    }
    if (
      response.status === 429 ||
      (response.status === 403 &&
        response.headers.get('x-ratelimit-remaining') === '0')
    ) {
      throw new GitHubApiError('RATE_LIMITED', parseRetryAfter(response));
    }
    if (!response.ok) {
      throw new GitHubApiError(
        'REJECTED',
        undefined,
        response.status,
      );
    }
    try {
      return await readBoundedJson(response);
    } catch (error) {
      if (error instanceof GitHubApiError) throw error;
      throw new GitHubApiError('REQUEST_FAILED');
    }
  }
}
