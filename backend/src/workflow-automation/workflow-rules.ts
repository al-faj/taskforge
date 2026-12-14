import { randomUUID } from 'node:crypto';

import {
  BadRequestException,
  ConflictException,
  NotFoundException,
} from '@nestjs/common';

import type {
  Prisma,
  WorkflowRule,
} from '@prisma/client';

import type {
  PrismaService,
} from '../prisma/prisma.service.js';

import {
  assertWorkflowManager,
} from './workflow-access.js';

import {
  validateWorkflowRule,
} from './workflow-validation.js';

export interface WorkflowScope {
  userId: string;
  organizationId: string;
  projectId: string;
}

const options = {
  maxWait: 3000,
  timeout: 10000,
};

async function databaseNow(
  tx: Prisma.TransactionClient,
): Promise<Date> {
  const rows = await tx.$queryRaw<{ now: Date }[]>`
    SELECT timezone('UTC', clock_timestamp()) AS "now"
  `;

  return rows[0]!.now;
}

async function authorize(
  tx: Prisma.TransactionClient,
  scope: WorkflowScope,
  write: boolean,
) {
  await assertWorkflowManager(
    tx,
    scope.userId,
    scope.organizationId,
    scope.projectId,
    write,
  );
}

function projectScope(scope: WorkflowScope) {
  return {
    organizationId: scope.organizationId,
    projectId: scope.projectId,
  };
}

export async function listWorkflowRules(
  prisma: PrismaService,
  scope: WorkflowScope,
): Promise<WorkflowRule[]> {
  return prisma.$transaction(async tx => {
    await authorize(tx, scope, false);

    return tx.workflowRule.findMany({
      where: projectScope(scope),
      orderBy: { trigger: 'asc' },
      take: 5,
    });
  }, options);
}

export async function createWorkflowRule(
  prisma: PrismaService,
  scope: WorkflowScope,
  trigger: unknown,
  action: unknown,
): Promise<WorkflowRule> {
  const validated = validateWorkflowRule(trigger, action);

  return prisma.$transaction(async tx => {
    await authorize(tx, scope, true);

    const existing = await tx.workflowRule.findFirst({
      where: {
        ...projectScope(scope),
        trigger: validated.trigger,
      },
      select: { id: true },
    });

    if (existing) {
      throw new ConflictException(
        'A workflow rule already exists for this trigger',
      );
    }

    return tx.workflowRule.create({
      data: {
        ...projectScope(scope),
        ...validated,
        enabled: false,
        revision: randomUUID(),
        createdById: scope.userId,
        effectiveAt: await databaseNow(tx),
      },
    });
  }, options);
}

export async function setWorkflowRuleEnabled(
  prisma: PrismaService,
  scope: WorkflowScope,
  ruleId: string,
  enabled: boolean,
): Promise<WorkflowRule> {
  if (typeof enabled !== 'boolean') {
    throw new BadRequestException('Invalid workflow state');
  }

  return prisma.$transaction(async tx => {
    await authorize(tx, scope, true);

    const existing = await tx.workflowRule.findFirst({
      where: {
        id: ruleId,
        ...projectScope(scope),
      },
    });

    if (!existing) {
      throw new NotFoundException('Workflow rule not found');
    }

    if (existing.enabled === enabled) {
      return existing;
    }

    return tx.workflowRule.update({
      where: { id: existing.id },
      data: {
        enabled,
        revision: randomUUID(),
        effectiveAt: await databaseNow(tx),
      },
    });
  }, options);
}

export async function deleteWorkflowRule(
  prisma: PrismaService,
  scope: WorkflowScope,
  ruleId: string,
): Promise<boolean> {
  return prisma.$transaction(async tx => {
    await authorize(tx, scope, true);

    const result = await tx.workflowRule.deleteMany({
      where: {
        id: ruleId,
        ...projectScope(scope),
      },
    });

    if (result.count !== 1) {
      throw new NotFoundException('Workflow rule not found');
    }

    return true;
  }, options);
}
