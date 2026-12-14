import { Injectable } from '@nestjs/common';
import type {
  GitHubWebhookDelivery,
  GitHubContributionState,
  Prisma,
} from '@prisma/client';
import { parseGitHubId, quoteGitHubIdNumbers } from './github-api.client.js';
import { GitHubWebhookHandler } from './github-webhook-processing.service.js';
import { GitHubLifecycleHandler } from './github-lifecycle.handler.js';

const MAX_VERIFICATION_AGE_MS = 30 * 60_000;
const MAX_COMMITS = 2048;
const MAX_LINKS = 2048;

function record(value: unknown): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new Error('Invalid GitHub contribution payload');
  }

  return value as Record<string, unknown>;
}

function providerDate(value: unknown): Date {
  if (typeof value !== 'string' || value.length > 64) {
    throw new Error('Invalid contribution timestamp');
  }

  const date = new Date(value);

  if (
    !Number.isFinite(date.getTime()) ||
    date.getUTCFullYear() < 1 ||
    date.getUTCFullYear() > 9999
  ) {
    throw new Error('Invalid contribution timestamp');
  }

  return date;
}

function taskReferences(value: unknown): string[] {
  if (value === null || value === undefined) return [];

  if (typeof value !== 'string') {
    throw new Error('Invalid contribution text');
  }

  const ids = new Set<string>();

  const pattern =
    /\[task:([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\]/gi;

  for (const match of value.matchAll(pattern)) {
    ids.add(match[1]!.toLowerCase());

    if (ids.size > 32) {
      throw new Error('Too many task references');
    }
  }

  return [...ids];
}

type Evidence = {
  kind: 'COMMIT' | 'PULL_REQUEST';
  externalKey: string;
  state: GitHubContributionState;
  providerUpdatedAt: Date;
  taskIds: string[];
};

function parsePush(payload: Record<string, unknown>): Evidence[] {
  if (typeof payload.ref !== 'string') {
    throw new Error('Invalid GitHub ref');
  }

  // Tags and branch deletions are not contribution evidence.
  if (!payload.ref.startsWith('refs/heads/') || payload.deleted === true) {
    return [];
  }

  if (!Array.isArray(payload.commits) || payload.commits.length > MAX_COMMITS) {
    throw new Error('Invalid GitHub commit list');
  }

  const seen = new Set<string>();
  const evidence: Evidence[] = [];

  for (const value of payload.commits as unknown[]) {
    const commit = record(value);

    if (typeof commit.id !== 'string' || !/^[0-9a-f]{40}$/.test(commit.id)) {
      throw new Error('Invalid commit SHA');
    }

    if (seen.has(commit.id)) continue;
    seen.add(commit.id);

    evidence.push({
      kind: 'COMMIT',
      externalKey: commit.id,
      state: 'COMMITTED',
      providerUpdatedAt: providerDate(commit.timestamp),
      taskIds: taskReferences(commit.message),
    });
  }

  return evidence;
}

function parsePullRequest(
  payload: Record<string, unknown>,
  repositoryId: string,
): Evidence[] {
  const pr = record(payload.pull_request);

  const baseRepository = record(record(pr.base).repo);

  if (parseGitHubId(baseRepository.id) !== repositoryId) {
    throw new Error('Pull request repository mismatch');
  }

  const number = payload.number;

  if (
    typeof number !== 'number' ||
    !Number.isSafeInteger(number) ||
    number <= 0 ||
    pr.number !== number ||
    (pr.state !== 'open' && pr.state !== 'closed') ||
    typeof pr.merged !== 'boolean' ||
    typeof pr.draft !== 'boolean'
  ) {
    throw new Error('Invalid pull request state');
  }

  if (pr.merged && pr.state !== 'closed') {
    throw new Error('Invalid merged pull request');
  }

  const state: GitHubContributionState = pr.merged
    ? 'MERGED'
    : pr.state === 'closed'
      ? 'CLOSED'
      : pr.draft
        ? 'DRAFT'
        : 'OPEN';

  const ids = [
    ...new Set([...taskReferences(pr.title), ...taskReferences(pr.body)]),
  ];

  if (ids.length > 32) {
    throw new Error('Too many pull request task references');
  }

  return [
    {
      kind: 'PULL_REQUEST',
      externalKey: String(number),
      state,
      providerUpdatedAt: providerDate(pr.updated_at),
      taskIds: ids,
    },
  ];
}

@Injectable()
export class GitHubContributionHandler extends GitHubWebhookHandler {
  constructor(private readonly lifecycle: GitHubLifecycleHandler) {
    super();
  }

  override async apply(
    tx: Prisma.TransactionClient,
    delivery: GitHubWebhookDelivery,
    raw: Buffer,
  ): Promise<void> {
    if (
      delivery.eventName === 'installation' ||
      delivery.eventName === 'installation_repositories'
    ) {
      return this.lifecycle.apply(tx, delivery, raw);
    }

    const payload = record(
      JSON.parse(quoteGitHubIdNumbers(raw.toString('utf8'))),
    );

    const { organizationId, installationId } = delivery;

    const installation = await tx.gitHubInstallation.findFirst({
      where: {
        id: installationId,
        organizationId,
        status: 'ACTIVE',
      },
    });

    if (!installation) return;

    if (
      installation.lastVerifiedAt.getTime() <
      Date.now() - MAX_VERIFICATION_AGE_MS
    ) {
      throw new Error('GitHub installation verification stale');
    }

    const remoteRepositoryId = parseGitHubId(record(payload.repository).id);

    const repository = await tx.gitHubRepository.findFirst({
      where: {
        organizationId,
        installationId,
        githubRepositoryId: remoteRepositoryId,
        status: 'ACTIVE',
        isArchived: false,
      },
      select: {
        id: true,
        projects: {
          where: {
            project: { status: 'ACTIVE' },
            // A delayed delivery cannot acquire a project mapping that did
            // not exist when TaskForge accepted that delivery.
            createdAt: { lte: delivery.receivedAt },
          },
          select: { projectId: true },
        },
      },
    });

    // Never create access from webhook payloads.
    if (!repository || repository.projects.length === 0) {
      return;
    }

    const evidence =
      delivery.eventName === 'push'
        ? parsePush(payload)
        : delivery.eventName === 'pull_request'
          ? parsePullRequest(payload, remoteRepositoryId)
          : [];

    if (evidence.length === 0) return;

    const totalLinks = evidence.reduce(
      (sum, item) => sum + item.taskIds.length,
      0,
    );

    if (totalLinks > MAX_LINKS) {
      throw new Error('Too many contribution links');
    }

    const allTaskIds = [...new Set(evidence.flatMap((item) => item.taskIds))];

    const tasks = await tx.task.findMany({
      where: {
        id: { in: allTaskIds },
        organizationId,
        projectId: {
          in: repository.projects.map((p) => p.projectId),
        },
        deletedAt: null,
      },
      select: {
        id: true,
        projectId: true,
      },
    });

    const taskMap = new Map(tasks.map((task) => [task.id, task]));

    const data = evidence.map((item) => ({
      organizationId,
      repositoryId: repository.id,
      kind: item.kind,
      externalKey: item.externalKey,
      state: item.state,
      providerUpdatedAt: item.providerUpdatedAt,
    }));

    const inserted = await tx.gitHubContribution.createManyAndReturn({
      data,
      skipDuplicates: true,
      select: { id: true },
    });

    const insertedIds = new Set(inserted.map((row) => row.id));

    const stored = await tx.gitHubContribution.findMany({
      where: {
        organizationId,
        repositoryId: repository.id,
        kind: evidence[0]!.kind,
        externalKey: {
          in: evidence.map((item) => item.externalKey),
        },
      },
    });

    const storedMap = new Map(stored.map((item) => [item.externalKey, item]));

    const links: Prisma.GitHubTaskContributionCreateManyInput[] = [];

    for (const item of evidence) {
      const row = storedMap.get(item.externalKey);

      if (!row) {
        throw new Error('Contribution persistence failed');
      }

      if (item.kind === 'PULL_REQUEST' && !insertedIds.has(row.id)) {
        const storedTime = row.providerUpdatedAt.getTime();
        const incomingTime = item.providerUpdatedAt.getTime();

        if (storedTime > incomingTime) continue;

        if (row.state === 'MERGED' && item.state !== 'MERGED') {
          continue;
        }

        // Equal timestamps cannot establish event ordering.
        // A merge is irreversible, so it can safely take precedence.
        if (
          storedTime === incomingTime &&
          !(item.state === 'MERGED' && row.state !== 'MERGED')
        ) {
          continue;
        }

        await tx.gitHubContribution.updateMany({
          where: {
            id: row.id,
            organizationId,
            repositoryId: repository.id,
          },
          data: {
            state: item.state,
            providerUpdatedAt: item.providerUpdatedAt,
          },
        });

        await tx.gitHubTaskContribution.deleteMany({
          where: {
            contributionId: row.id,
            organizationId,
            repositoryId: repository.id,
          },
        });
      }

      for (const taskId of item.taskIds) {
        const task = taskMap.get(taskId);

        if (!task) continue;

        links.push({
          organizationId,
          projectId: task.projectId,
          repositoryId: repository.id,
          contributionId: row.id,
          taskId,
        });
      }
    }

    if (links.length > 0) {
      await tx.gitHubTaskContribution.createMany({
        data: links,
        skipDuplicates: true,
      });
    }

    // Contribution evidence never changes task status,
    // assignee, checklist completion, or approval.
  }
}
