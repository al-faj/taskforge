import { permissionsMatch } from './github-permissions.js';
import { revokeGitHubInstallation } from './github-installation-revocation.js';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  GitHubAccountType,
  GitHubInstallationStatus,
  GitHubRepositorySelection,
  GitHubRepositoryStatus,
  Prisma,
  ProjectStatus,
  Role,
} from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service.js';
import {
  GitHubApiClient,
  type GitHubInstallationSnapshot,
  type GitHubRepositorySnapshot,
  parseGitHubId,
} from './github-api.client.js';
import {
  createGitHubConnectionState,
  createGitHubPkceChallenge,
  deriveGitHubPkceVerifier,
  GITHUB_CONNECTION_TTL_MS,
  hashGitHubConnectionState,
} from './github-connection-state.js';
import type {
  CompleteGitHubConnectionInput,
  GitHubProjectRepositoryInput,
  PrepareGitHubAuthorizationInput,
} from './dto/github-integration.input.js';
import { GitHubSecurityService } from './github-security.service.js';

const GITHUB_DISABLED = 'GitHub integration is disabled';
const ADMIN_ONLY = 'Only organization admins can connect GitHub';
const INVALID_ATTEMPT = 'Invalid or expired GitHub connection attempt';
const INSTALLATION_UNVERIFIED = 'GitHub installation could not be verified';
const INSTALLATION_CLAIMED = 'GitHub installation is already connected';
const PERMISSION_MISMATCH =
  'GitHub permissions do not match the approved read-only scope';
const REPOSITORY_UNVERIFIED = 'GitHub repository access could not be verified';
const CONNECTION_NOT_FOUND = 'GitHub connection not found';
const REPOSITORY_NOT_FOUND = 'GitHub repository not found';
const LINK_ROLE =
  'Only admins and project managers can link GitHub repositories';
const PROJECT_LINK_NOT_FOUND =
  'GitHub repository is not connected to this project';


type VerifiedConnection = {
  installation: GitHubInstallationSnapshot;
  repositories: GitHubRepositorySnapshot[];
};

@Injectable()
export class GitHubIntegrationService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService,
    private readonly security: GitHubSecurityService,
    private readonly github: GitHubApiClient,
  ) {}

  async beginConnection(userId: string, organizationId: string) {
    this.assertEnabled();
    const state = createGitHubConnectionState();
    const stateHash = hashGitHubConnectionState(state);
    const expiresAt = new Date(Date.now() + GITHUB_CONNECTION_TTL_MS);

    await this.prisma.$transaction(async (tx) => {
      const rows = await tx.$queryRaw<{ role: Role }[]>`
        SELECT role FROM "OrganizationMember"
        WHERE "userId" = ${userId} AND "organizationId" = ${organizationId}
        FOR UPDATE
      `;
      if (rows[0]?.role !== Role.ADMIN) {
        throw new ForbiddenException(ADMIN_ONLY);
      }
      await tx.gitHubConnectionAttempt.deleteMany({
        where: { organizationId, requestedByUserId: userId, consumedAt: null },
      });
      await tx.gitHubConnectionAttempt.create({
        data: {
          organizationId,
          requestedByUserId: userId,
          stateHash,
          expiresAt,
        },
      });
    });

    const slug = this.requiredConfig('GITHUB_APP_SLUG');
    const installationUrl = new URL(
      `/apps/${encodeURIComponent(slug)}/installations/new`,
      'https://github.com',
    );
    installationUrl.searchParams.set('state', state);
    return { installationUrl: installationUrl.toString(), expiresAt };
  }

  async prepareAuthorization(
    userId: string,
    input: PrepareGitHubAuthorizationInput,
  ) {
    this.assertEnabled();
    parseGitHubId(input.installationId);
    await this.assertAdmin(userId, input.organizationId);
    const stateHash = hashGitHubConnectionState(input.state);
    const now = new Date();
    const updated = await this.prisma.gitHubConnectionAttempt.updateMany({
      where: {
        stateHash,
        organizationId: input.organizationId,
        requestedByUserId: userId,
        candidateInstallationId: null,
        authorizationStartedAt: null,
        consumedAt: null,
        expiresAt: { gt: now },
      },
      data: {
        candidateInstallationId: input.installationId,
        authorizationStartedAt: now,
      },
    });
    if (updated.count !== 1) throw new BadRequestException(INVALID_ATTEMPT);

    const attempt = await this.prisma.gitHubConnectionAttempt.findUnique({
      where: { stateHash },
      select: { expiresAt: true },
    });
    if (!attempt) throw new BadRequestException(INVALID_ATTEMPT);
    return this.authorizationStart(input.state, attempt.expiresAt);
  }

  private authorizationStart(state: string, expiresAt: Date) {
    const verifier = deriveGitHubPkceVerifier(
      state,
      this.requiredConfig('GITHUB_CONNECTION_SECRET'),
    );
    const authorizationUrl = new URL(
      '/login/oauth/authorize',
      'https://github.com',
    );
    authorizationUrl.searchParams.set(
      'client_id',
      this.requiredConfig('GITHUB_APP_CLIENT_ID'),
    );
    authorizationUrl.searchParams.set('redirect_uri', this.callbackUrl());
    authorizationUrl.searchParams.set('state', state);
    authorizationUrl.searchParams.set(
      'code_challenge',
      createGitHubPkceChallenge(verifier),
    );
    authorizationUrl.searchParams.set('code_challenge_method', 'S256');
    authorizationUrl.searchParams.set('prompt', 'select_account');

    return {
      authorizationUrl: authorizationUrl.toString(),
      expiresAt,
    };
  }

  async beginReconnect(
    userId: string,
    organizationId: string,
    connectionId: string,
  ) {
    this.assertEnabled();
    await this.assertAdmin(userId, organizationId);

    const existing = await this.prisma.gitHubInstallation.findFirst({
      where: {
        id: connectionId,
        organizationId,
        status: GitHubInstallationStatus.DISCONNECTED,
      },
      select: { githubInstallationId: true },
    });

    if (!existing) {
      throw new NotFoundException(CONNECTION_NOT_FOUND);
    }

    const installationId = existing.githubInstallationId;
    const state = createGitHubConnectionState();
    const stateHash = hashGitHubConnectionState(state);
    const expiresAt = new Date(Date.now() + GITHUB_CONNECTION_TTL_MS);

    const authorization = this.authorizationStart(state, expiresAt);

    await this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`
        SELECT 1 AS locked
        FROM pg_advisory_xact_lock(
          hashtextextended(${installationId}, 0)
        )
      `;

      await tx.$queryRaw`
        SELECT id FROM "GitHubInstallation"
        WHERE id = ${connectionId}
          AND "organizationId" = ${organizationId}
        FOR UPDATE
      `;

      const role = await this.lockOrganizationRole(
        tx,
        userId,
        organizationId,
      );

      if (role !== Role.ADMIN) {
        throw new ForbiddenException(ADMIN_ONLY);
      }

      const current = await tx.gitHubInstallation.findFirst({
        where: {
          id: connectionId,
          organizationId,
          githubInstallationId: installationId,
          status: GitHubInstallationStatus.DISCONNECTED,
        },
      });

      if (!current) {
        throw new NotFoundException(CONNECTION_NOT_FOUND);
      }

      await tx.gitHubConnectionAttempt.deleteMany({
        where: {
          organizationId,
          requestedByUserId: userId,
          consumedAt: null,
        },
      });

      await tx.gitHubConnectionAttempt.create({
        data: {
          organizationId,
          requestedByUserId: userId,
          stateHash,
          candidateInstallationId: installationId,
          authorizationStartedAt: new Date(),
          expiresAt,
        },
      });
    });

    return {
      ...authorization,
      installationId,
    };
  }

  async completeConnection(
    userId: string,
    input: CompleteGitHubConnectionInput,
  ) {
    this.assertEnabled();
    parseGitHubId(input.installationId);
    await this.assertAdmin(userId, input.organizationId);
    const stateHash = hashGitHubConnectionState(input.state);
    const attempt = await this.prisma.gitHubConnectionAttempt.findFirst({
      where: {
        stateHash,
        organizationId: input.organizationId,
        requestedByUserId: userId,
        candidateInstallationId: input.installationId,
        authorizationStartedAt: { not: null },
        consumedAt: null,
        expiresAt: { gt: new Date() },
      },
    });
    if (!attempt) throw new BadRequestException(INVALID_ATTEMPT);

    const verifier = deriveGitHubPkceVerifier(
      input.state,
      this.requiredConfig('GITHUB_CONNECTION_SECRET'),
    );

    let verified: VerifiedConnection;
    let userToken = '';
    try {
      userToken = await this.github.exchangeUserCode({
        clientId: this.requiredConfig('GITHUB_APP_CLIENT_ID'),
        clientSecret: this.requiredConfig('GITHUB_APP_CLIENT_SECRET'),
        code: input.code,
        codeVerifier: verifier,
        redirectUri: this.callbackUrl(),
      });
      verified = await this.verifyConnection(userToken, input.installationId);
    } catch (error) {
      if (
        error instanceof BadRequestException ||
        error instanceof ForbiddenException
      ) {
        throw error;
      }
      throw new BadRequestException(INSTALLATION_UNVERIFIED);
    } finally {
      userToken = '';
    }

    try {
      return await this.persistVerifiedConnection(
        userId,
        input.organizationId,
        attempt.id,
        stateHash,
        verified,
      );
    } catch (error) {
      if (
        error instanceof ConflictException ||
        error instanceof ForbiddenException
      ) {
        throw error;
      }
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === 'P2002'
      ) {
        throw new ConflictException(INSTALLATION_CLAIMED);
      }
      throw error;
    }
  }

  async listConnections(userId: string, organizationId: string) {
    this.assertEnabled();
    await this.assertAdmin(userId, organizationId);
    const rows = await this.prisma.gitHubInstallation.findMany({
      where: { organizationId },
      include: {
        repositories: {
          include: { projects: { select: { projectId: true } } },
          orderBy: [{ ownerLogin: 'asc' }, { name: 'asc' }],
        },
      },
      orderBy: { createdAt: 'asc' },
    });
    return rows.map((row) => this.connectionView(row));
  }

  async linkRepository(userId: string, input: GitHubProjectRepositoryInput) {
    this.assertEnabled();
    await this.assertProjectLinkAccess(
      userId,
      input.organizationId,
      input.projectId,
    );
    const repository = await this.prisma.gitHubRepository.findFirst({
      where: {
        id: input.repositoryId,
        organizationId: input.organizationId,
        status: GitHubRepositoryStatus.ACTIVE,
        isArchived: false,
        installation: { status: GitHubInstallationStatus.ACTIVE },
      },
      include: { installation: true },
    });
    if (!repository) throw new NotFoundException(REPOSITORY_NOT_FOUND);

    await this.verifyRepositoryStillAccessible(repository);
    return this.prisma.$transaction(async (tx) => {
      // Installation-first is the shared lock order used by webhook
      // revocation. This prevents a link/revocation deadlock and ensures the
      // provider result is rechecked against current local authorization.
      await tx.$queryRaw`
        SELECT id FROM "GitHubInstallation"
        WHERE id = ${repository.installationId}
          AND "organizationId" = ${input.organizationId}
        FOR UPDATE
      `;

      await this.lockProjectLinkAccess(
        tx,
        userId,
        input.organizationId,
        input.projectId,
      );

      const current = await tx.gitHubRepository.findFirst({
        where: {
          id: repository.id,
          organizationId: input.organizationId,
          installationId: repository.installationId,
          status: GitHubRepositoryStatus.ACTIVE,
          isArchived: false,
          installation: {
            status: GitHubInstallationStatus.ACTIVE,
          },
        },
      });

      if (!current) throw new NotFoundException(REPOSITORY_NOT_FOUND);

      const currentInstallation =
        await tx.gitHubInstallation.findFirst({
          where: {
            id: repository.installationId,
            organizationId: input.organizationId,
            status: GitHubInstallationStatus.ACTIVE,
          },
          select: {
            connectionGeneration: true,
          },
        });

      if (
        !currentInstallation ||
        currentInstallation.connectionGeneration !==
          repository.installation.connectionGeneration ||
        current.updatedAt.getTime() !== repository.updatedAt.getTime()
      ) {
        throw new ForbiddenException(REPOSITORY_UNVERIFIED);
      }

      const pendingLifecycle =
        await tx.gitHubWebhookDelivery.findFirst({
          where: {
            organizationId: input.organizationId,
            installationId: repository.installationId,
            eventName: {
              in: ['installation', 'installation_repositories'],
            },
            OR: [
              {
                status: {
                  in: ['PENDING', 'PROCESSING'],
                },
              },
              {
                status: 'DEAD_LETTER',
                connectionGeneration:
                  repository.installation.connectionGeneration,
              },
            ],
          },
          select: { id: true },
        });

      if (pendingLifecycle) {
        throw new ForbiddenException(REPOSITORY_UNVERIFIED);
      }

      await tx.gitHubProjectRepository.upsert({
        where: {
          organizationId_projectId_repositoryId: {
            organizationId: input.organizationId,
            projectId: input.projectId,
            repositoryId: input.repositoryId,
          },
        },
        create: {
          organizationId: input.organizationId,
          projectId: input.projectId,
          repositoryId: input.repositoryId,
          connectedByUserId: userId,
        },
        update: {},
      });

      return this.repositoryView({
        ...current,
        projects: [{ projectId: input.projectId }],
      });
    });
  }

  async unlinkRepository(userId: string, input: GitHubProjectRepositoryInput) {
    this.assertEnabled();

    return this.prisma.$transaction(async (tx) => {
      await this.lockProjectLinkAccess(
        tx,
        userId,
        input.organizationId,
        input.projectId,
      );

      const deleted = await tx.gitHubProjectRepository.deleteMany({
        where: {
          organizationId: input.organizationId,
          projectId: input.projectId,
          repositoryId: input.repositoryId,
        },
      });

      if (deleted.count !== 1)
        throw new NotFoundException(PROJECT_LINK_NOT_FOUND);

      return true;
    });
  }

  async disconnect(
    userId: string,
    organizationId: string,
    connectionId: string,
  ) {
    this.assertEnabled();
    await this.assertAdmin(userId, organizationId);
    return this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`
        SELECT id FROM "GitHubInstallation"
        WHERE id = ${connectionId}
          AND "organizationId" = ${organizationId}
        FOR UPDATE
      `;

      const role = await this.lockOrganizationRole(tx, userId, organizationId);

      if (role !== Role.ADMIN) throw new ForbiddenException(ADMIN_ONLY);

      const connection = await tx.gitHubInstallation.findFirst({
        where: { id: connectionId, organizationId },
        select: { id: true, status: true },
      });
      if (!connection) throw new NotFoundException(CONNECTION_NOT_FOUND);
      if (connection.status === GitHubInstallationStatus.DISCONNECTED)
        return true;
      const updated = await revokeGitHubInstallation(
        tx,
        organizationId,
        connectionId,
      );

      if (!updated)
        throw new ConflictException('Concurrent update detected, please retry');
      return true;
    });
  }

  private async verifyConnection(
    userToken: string,
    installationId: string,
  ): Promise<VerifiedConnection> {
    const user = await this.github.getAuthenticatedUser(userToken);
    const userInstallation = await this.github.findUserInstallation(
      userToken,
      installationId,
    );
    if (!userInstallation)
      throw new ForbiddenException(INSTALLATION_UNVERIFIED);

    const appJwt = this.security.createAppJwt();
    const appInstallation = await this.github.getAppInstallation(
      appJwt,
      installationId,
    );
    this.assertInstallationMatches(userInstallation, appInstallation);
    this.assertApprovedInstallation(appInstallation);

    if (appInstallation.account.type === 'User') {
      if (user.id !== appInstallation.account.id) {
        throw new ForbiddenException(INSTALLATION_UNVERIFIED);
      }
    } else {
      const membership = await this.github.getOrganizationMembership(
        userToken,
        appInstallation.account.login,
      );
      if (membership.state !== 'active' || membership.role !== 'admin') {
        throw new ForbiddenException(INSTALLATION_UNVERIFIED);
      }
    }

    const userRepositories = await this.github.listUserInstallationRepositories(
      userToken,
      installationId,
    );
    const installationToken = await this.github.createInstallationToken(
      appJwt,
      installationId,
    );
    const appRepositories = await this.github.listInstallationRepositories(
      installationToken.token,
    );
    this.assertRepositorySetsMatch(userRepositories, appRepositories);
    return { installation: appInstallation, repositories: appRepositories };
  }

  private assertInstallationMatches(
    user: GitHubInstallationSnapshot,
    app: GitHubInstallationSnapshot,
  ) {
    if (
      user.id !== app.id ||
      user.appId !== app.appId ||
      user.account.id !== app.account.id ||
      user.account.type !== app.account.type
    ) {
      throw new ForbiddenException(INSTALLATION_UNVERIFIED);
    }
  }

  private assertApprovedInstallation(installation: GitHubInstallationSnapshot) {
    if (
      installation.appId !== this.requiredConfig('GITHUB_APP_ID') ||
      installation.suspendedAt !== null
    ) {
      throw new ForbiddenException(INSTALLATION_UNVERIFIED);
    }
    if (!permissionsMatch(installation.account.type, installation.permissions)) {
      throw new ForbiddenException(PERMISSION_MISMATCH);
    }
  }

  private assertRepositorySetsMatch(
    userRows: GitHubRepositorySnapshot[],
    appRows: GitHubRepositorySnapshot[],
  ) {
    const userIds = new Set(userRows.map((row) => row.id));
    const appIds = new Set(appRows.map((row) => row.id));
    if (
      userIds.size !== userRows.length ||
      appIds.size !== appRows.length ||
      userIds.size !== appIds.size ||
      [...appIds].some((id) => !userIds.has(id))
    ) {
      throw new ForbiddenException(REPOSITORY_UNVERIFIED);
    }
  }

  private async persistVerifiedConnection(
    userId: string,
    organizationId: string,
    attemptId: string,
    stateHash: string,
    verified: VerifiedConnection,
  ) {
    for (let attemptNumber = 0; attemptNumber < 3; attemptNumber++) {
      try {
        const row = await this.prisma.$transaction(
          async (tx) => {
            await tx.$queryRaw`
              SELECT 1 AS locked FROM pg_advisory_xact_lock(hashtextextended(${verified.installation.id}, 0))
            `;

            // Synchronize stale provider verification with every local
            // revocation path before checking whether the OAuth attempt is
            // still valid. A revocation consumes pending attempts while
            // holding this same row lock.
            await tx.$queryRaw`
              SELECT id FROM "GitHubInstallation"
              WHERE "githubInstallationId" = ${verified.installation.id}
              FOR UPDATE
            `;

            const role = await this.lockOrganizationRole(
              tx,
              userId,
              organizationId,
            );
            if (role !== Role.ADMIN) {
              throw new ForbiddenException(ADMIN_ONLY);
            }

            const currentAttempt = await tx.gitHubConnectionAttempt.findFirst({
              where: {
                id: attemptId,
                stateHash,
                organizationId,
                requestedByUserId: userId,
                candidateInstallationId: verified.installation.id,
                consumedAt: null,
                expiresAt: { gt: new Date() },
              },
            });
            if (!currentAttempt) throw new BadRequestException(INVALID_ATTEMPT);

            const existing = await tx.gitHubInstallation.findUnique({
              where: { githubInstallationId: verified.installation.id },
            });
            if (existing && existing.organizationId !== organizationId) {
              throw new ConflictException(INSTALLATION_CLAIMED);
            }
            if (
              existing &&
              (existing.githubAccountId !== verified.installation.account.id ||
                existing.githubAppId !== verified.installation.appId)
            ) {
              throw new ConflictException(INSTALLATION_CLAIMED);
            }

            if (existing) {
              const pendingLifecycle =
                await tx.gitHubWebhookDelivery.findFirst({
                  where: {
                    organizationId,
                    installationId: existing.id,
                    eventName: {
                      in: ['installation', 'installation_repositories'],
                    },
                    OR: [
                      {
                        status: {
                          in: ['PENDING', 'PROCESSING'],
                        },
                      },
                      {
                        status: 'DEAD_LETTER',
                        connectionGeneration: existing.connectionGeneration,
                        ...(existing.status === GitHubInstallationStatus.ACTIVE
                          ? {}
                          : {
                              terminalAt: {
                                gte: currentAttempt.authorizationStartedAt ??
                                  currentAttempt.createdAt,
                              },
                            }),
                      },
                    ],
                  },
                  select: { id: true },
                });

              if (pendingLifecycle) {
                throw new BadRequestException(INVALID_ATTEMPT);
              }
            }

            const installationData = {
              githubAppId: verified.installation.appId,
              githubAccountId: verified.installation.account.id,
              accountLogin: verified.installation.account.login,
              accountType:
                verified.installation.account.type === 'User'
                  ? GitHubAccountType.USER
                  : GitHubAccountType.ORGANIZATION,
              repositorySelection:
                verified.installation.repositorySelection === 'all'
                  ? GitHubRepositorySelection.ALL
                  : GitHubRepositorySelection.SELECTED,
              permissions: { ...verified.installation.permissions },
              status: GitHubInstallationStatus.ACTIVE,
              connectedByUserId: userId,
              lastVerifiedAt: new Date(),
              disconnectedAt: null,
              reconciliationToken: null,
              reconciliationLockedAt: null,
            } satisfies Prisma.GitHubInstallationUncheckedUpdateInput;

            const installation = existing
              ? await tx.gitHubInstallation.update({
                  where: { id: existing.id },
                  data: {
                    ...installationData,
                    connectionGeneration: { increment: 1 },
                  },
                })
              : await tx.gitHubInstallation.create({
                  data: {
                    organizationId,
                    githubInstallationId: verified.installation.id,
                    ...installationData,
                  },
                });

            const activeGitHubIds: string[] = [];
            for (const repository of verified.repositories) {
              activeGitHubIds.push(repository.id);
              const claimed = await tx.gitHubRepository.findUnique({
                where: { githubRepositoryId: repository.id },
                include: { installation: { select: { status: true } } },
              });
              if (claimed && claimed.organizationId !== organizationId) {
                throw new ConflictException(INSTALLATION_CLAIMED);
              }
              if (
                claimed &&
                claimed.installationId !== installation.id &&
                claimed.installation.status === GitHubInstallationStatus.ACTIVE
              ) {
                throw new ConflictException(INSTALLATION_CLAIMED);
              }
              const data = {
                installationId: installation.id,
                ownerLogin: repository.ownerLogin,
                name: repository.name,
                defaultBranch: repository.defaultBranch,
                isPrivate: repository.isPrivate,
                isArchived: repository.isArchived,
                status: GitHubRepositoryStatus.ACTIVE,
                removedAt: null,
              };
              if (claimed) {
                await tx.gitHubRepository.update({
                  where: { id: claimed.id },
                  data,
                });
              } else {
                await tx.gitHubRepository.create({
                  data: {
                    organizationId,
                    githubRepositoryId: repository.id,
                    ...data,
                  },
                });
              }
            }

            await tx.gitHubRepository.updateMany({
              where: {
                organizationId,
                installationId: installation.id,
                ...(activeGitHubIds.length
                  ? { githubRepositoryId: { notIn: activeGitHubIds } }
                  : {}),
                status: GitHubRepositoryStatus.ACTIVE,
              },
              data: {
                status: GitHubRepositoryStatus.REMOVED,
                removedAt: new Date(),
              },
            });
            await tx.gitHubProjectRepository.deleteMany({
              where: {
                organizationId,
                repository: {
                  installationId: installation.id,
                  status: GitHubRepositoryStatus.REMOVED,
                },
              },
            });

            const consumed = await tx.gitHubConnectionAttempt.updateMany({
              where: { id: attemptId, stateHash, consumedAt: null },
              data: { consumedAt: new Date() },
            });
            if (consumed.count !== 1)
              throw new BadRequestException(INVALID_ATTEMPT);

            return tx.gitHubInstallation.findUniqueOrThrow({
              where: { id: installation.id },
              include: {
                repositories: {
                  include: { projects: { select: { projectId: true } } },
                  orderBy: [{ ownerLogin: 'asc' }, { name: 'asc' }],
                },
              },
            });
          },
          {
            isolationLevel: Prisma.TransactionIsolationLevel.Serializable,
            maxWait: 5_000,
            timeout: 15_000,
          },
        );
        return this.connectionView(row);
      } catch (error) {
        if (
          error instanceof Prisma.PrismaClientKnownRequestError &&
          error.code === 'P2034' &&
          attemptNumber < 2
        ) {
          continue;
        }
        throw error;
      }
    }
    throw new ConflictException('Concurrent update detected, please retry');
  }

  private async verifyRepositoryStillAccessible(repository: {
    githubRepositoryId: string;
    installation: {
      githubInstallationId: string;
      githubAppId: string;
      githubAccountId: string;
      accountType: GitHubAccountType;
      repositorySelection: GitHubRepositorySelection;
    };
  }) {
    try {
      const appJwt = this.security.createAppJwt();
      const installation = await this.github.getAppInstallation(
        appJwt,
        repository.installation.githubInstallationId,
      );
      this.assertApprovedInstallation(installation);
      if (
        installation.id !== repository.installation.githubInstallationId ||
        installation.appId !== repository.installation.githubAppId ||
        installation.account.id !== repository.installation.githubAccountId ||
        installation.account.type !==
          (repository.installation.accountType === GitHubAccountType.USER
            ? 'User'
            : 'Organization') ||
        installation.repositorySelection !==
          (repository.installation.repositorySelection ===
          GitHubRepositorySelection.ALL
            ? 'all'
            : 'selected')
      ) {
        throw new Error('installation identity changed');
      }
      const token = await this.github.createInstallationToken(
        appJwt,
        installation.id,
        [repository.githubRepositoryId],
      );
      const repositories = await this.github.listInstallationRepositories(
        token.token,
      );
      if (
        repositories.length !== 1 ||
        repositories[0]!.id !== repository.githubRepositoryId ||
        repositories[0]!.isArchived
      ) {
        throw new Error('repository inaccessible');
      }
    } catch {
      throw new ForbiddenException(REPOSITORY_UNVERIFIED);
    }
  }

  private async lockOrganizationRole(
    tx: Prisma.TransactionClient,
    userId: string,
    organizationId: string,
  ): Promise<Role> {
    const rows = await tx.$queryRaw<{ role: Role }[]>`
      SELECT role FROM "OrganizationMember"
      WHERE "userId" = ${userId}
        AND "organizationId" = ${organizationId}
      FOR UPDATE
    `;

    if (!rows[0])
      throw new ForbiddenException('You are not a member of this organization');

    return rows[0].role;
  }

  private async lockProjectLinkAccess(
    tx: Prisma.TransactionClient,
    userId: string,
    organizationId: string,
    projectId: string,
  ): Promise<void> {
    const role = await this.lockOrganizationRole(tx, userId, organizationId);

    if (role !== Role.ADMIN && role !== Role.MANAGER)
      throw new ForbiddenException(LINK_ROLE);

    const projects = await tx.$queryRaw<{ status: ProjectStatus }[]>`
      SELECT status FROM "Project"
      WHERE id = ${projectId}
        AND "organizationId" = ${organizationId}
      FOR UPDATE
    `;

    if (!projects[0]) throw new NotFoundException('Project not found');

    if (projects[0].status === ProjectStatus.ARCHIVED)
      throw new BadRequestException('Archived projects cannot be updated');

    if (role === Role.MANAGER) {
      const members = await tx.$queryRaw<{ id: string }[]>`
        SELECT id FROM "ProjectMember"
        WHERE "projectId" = ${projectId}
          AND "userId" = ${userId}
          AND "organizationId" = ${organizationId}
        FOR UPDATE
      `;

      if (!members[0]) throw new ForbiddenException(LINK_ROLE);
    }
  }

  private async assertMember(userId: string, organizationId: string) {
    const member = await this.prisma.organizationMember.findUnique({
      where: { userId_organizationId: { userId, organizationId } },
      select: { role: true },
    });
    if (!member) {
      throw new ForbiddenException('You are not a member of this organization');
    }
    return member;
  }

  private async assertAdmin(userId: string, organizationId: string) {
    const member = await this.assertMember(userId, organizationId);
    if (member.role !== Role.ADMIN) throw new ForbiddenException(ADMIN_ONLY);
  }

  private async assertProjectLinkAccess(
    userId: string,
    organizationId: string,
    projectId: string,
  ) {
    const member = await this.assertMember(userId, organizationId);
    if (member.role === Role.EMPLOYEE) throw new ForbiddenException(LINK_ROLE);
    const project = await this.prisma.project.findUnique({
      where: { id_organizationId: { id: projectId, organizationId } },
      select: { status: true },
    });
    if (!project) throw new NotFoundException('Project not found');
    if (project.status === ProjectStatus.ARCHIVED) {
      throw new BadRequestException('Archived projects cannot be updated');
    }
    if (member.role === Role.MANAGER) {
      const projectMember = await this.prisma.projectMember.findFirst({
        where: { projectId, userId, organizationId },
        select: { id: true },
      });
      if (!projectMember) throw new ForbiddenException(LINK_ROLE);
    }
  }

  private assertEnabled() {
    if (!this.security.isEnabled())
      throw new NotFoundException(GITHUB_DISABLED);
  }

  private requiredConfig(key: string): string {
    const value = this.config.get<string>(key);
    if (!value)
      throw new Error('GitHub integration configuration is unavailable');
    return value;
  }

  private callbackUrl(): string {
    return this.requiredConfig('GITHUB_OAUTH_CALLBACK_URL');
  }

  private repositoryView(row: {
    id: string;
    ownerLogin: string;
    name: string;
    defaultBranch: string | null;
    isPrivate: boolean;
    isArchived: boolean;
    status: GitHubRepositoryStatus;
    projects: { projectId: string }[];
  }) {
    return {
      id: row.id,
      ownerLogin: row.ownerLogin,
      name: row.name,
      defaultBranch: row.defaultBranch,
      isPrivate: row.isPrivate,
      isArchived: row.isArchived,
      status: row.status,
      projectIds: row.projects.map((item) => item.projectId),
    };
  }

  private connectionView(row: {
    id: string;
    organizationId: string;
    accountLogin: string;
    accountType: GitHubAccountType;
    repositorySelection: GitHubRepositorySelection;
    status: GitHubInstallationStatus;
    lastVerifiedAt: Date;
    disconnectedAt: Date | null;
    repositories: Array<{
      id: string;
      ownerLogin: string;
      name: string;
      defaultBranch: string | null;
      isPrivate: boolean;
      isArchived: boolean;
      status: GitHubRepositoryStatus;
      projects: { projectId: string }[];
    }>;
  }) {
    return {
      id: row.id,
      organizationId: row.organizationId,
      accountLogin: row.accountLogin,
      accountType: row.accountType,
      repositorySelection: row.repositorySelection,
      status: row.status,
      lastVerifiedAt: row.lastVerifiedAt,
      disconnectedAt: row.disconnectedAt,
      repositories: row.repositories.map((repository) =>
        this.repositoryView(repository),
      ),
    };
  }
}
