import { HttpException, Logger } from '@nestjs/common';
import type { GraphQLFormattedError } from 'graphql';
import {
  VALIDATION_FALLBACK,
  describeValidationFailures,
  recordedValidationFailures,
} from './safe-validation.js';

const logger = new Logger('GraphQLError');

/**
 * Messages the application throws ON PURPOSE for clients, taken from the
 * actual `throw new ...Exception(...)` calls in src/. In production an
 * HttpException message is sent to the client only if it is listed here.
 *
 * public-messages.spec.ts fails when a thrown message is missing from this set
 * (add it only after deciding that it is safe to show) or when an entry here is
 * no longer thrown anywhere (remove it).
 *
 * Known trade-offs (accepted, see notes):
 * - 'Email already registered' confirms that an account exists (account
 *   enumeration). Mitigation: register is rate limited to 5 requests/minute.
 * - 'This user is already a member' and 'An active invitation already exists
 *   for this email' are only thrown AFTER the caller was verified as an
 *   ADMIN/MANAGER of that organization (invitations.service.ts).
 * - 'You are already a member of this organization' is only thrown to the
 *   authenticated user about their own membership (invitation accept flow).
 */
export const PUBLIC_ERROR_MESSAGES: ReadonlySet<string> = new Set([
  'Invalid profile name',
  'Invalid profile photo',
  'Invalid member designation',
  'Invalid task date range',
  'Invalid sprint details',
  'Invalid sprint date range',
  'Invalid sprint page',
  'Sprint task limit exceeded',
  'Sprint backlog limit exceeded',
  'Cannot modify sprints in an archived project',
  'Sprint not found',
  'Sprint is not planned',
  'Sprint is not active',
  'Task already belongs to a sprint',
  'Project already has an active sprint',
  'Sprint contains unavailable tasks',
  'Project timeline exceeds supported size',
  // AI Assistant and Workflow Automation
  'AI assistant project access denied',
  'AI assistant indexing denied',
  'External AI processing requires acknowledgement',
  'Task source changed',
  'Invalid search limit',
  'AI assistant project consent required',
  'AI assistant policy access denied',
  'AI assistant unavailable for archived projects',
  'Invalid AI assistant quota reservation',
  'AI assistant usage limit reached',
  'Invalid assistant question',
  'Project data changed; ask again',
  'Discussion access denied',
  'Invalid discussion AI mode',
  'Invalid attachment selection',
  'Invalid Forge AI question',
  'Discussion changed; ask again',
  'Invalid indexing scope',
  'Invalid task cursor',
  'Invalid indexing job',
  'Indexing job not found',
  'Too many task identifiers',
  'Invalid page size',
  'Workflow access denied',
  'Invalid workflow history cursor',
  'A workflow rule already exists for this trigger',
  'Invalid workflow state',
  'Workflow rule not found',
  'Invalid workflow trigger or action',
  'Workflow automation is disabled',
  // auth.service.ts, jwt-auth.guard.ts
  'Email already registered',
  'Invalid email or password',
  'Invalid or expired refresh token',
  'Missing access token',
  'Invalid or expired access token',
  'Notification stream limit reached',
  // project announcements
  'Invalid announcement cursor',
  'Project announcement access denied',
  'Announcement page size must be an integer between 1 and 50',
  'Announcement not found',
  'Announcement title must be 1 to 120 valid characters',
  'Announcement body must be 1 to 3000 valid characters',
  'Invalid announcement priority',
  'Invalid publication retry identifier',
  'Publication retry does not match the original announcement',
  'Managers may only edit or remove their own announcements',
  'At least one announcement field must be updated',
  'Unauthorized', // Nest default for `new UnauthorizedException()`
  // roles.guard.ts
  'Authentication required',
  'Missing x-organization-id header',
  // tenancy and roles (several services)
  'You are not a member of this organization',
  'Insufficient role',
  // organizations: members and invitations
  'Member not found',
  'Only organization admins can invite members',
  'Organization not found',
  'This user is already a member',
  'An active invitation already exists for this email',
  'You are already a member of this organization',
  'Invalid or expired invitation',
  'Invalid email address',
  'Invalid new password',
  'Invalid or expired password reset token',
  'Invalid or expired email verification token',
  'Email verification required',
  'Invalid search input',
  'Organization access denied',
  'An organization must have at least one admin',
  'Concurrent update detected, please retry',
  'Cannot remove this member because they created tasks in this organization. Reassign or archive those tasks first.',
  // projects.service.ts
  'Project not found',
  'Only organization admins can manage projects',
  'Managers can add or remove only employees from project teams',
  'Reassign tasks before removing this project member',
  'You must be a project member to access this project',
  'Name cannot be empty',
  'Project name must be 1 to 100 valid characters',
  'Project description must be 1000 valid characters or fewer',
  'Nothing to update',
  'Archived projects cannot be updated',
  'Cannot modify tasks in an archived project',
  'You must be a project member to create tasks',
  'Only admins and managers can create tasks',
  'Assignee must be a member of this project',
  'Managers can assign tasks only to project employees',
  'Task title cannot be empty',
  'Task title must be 1 to 200 valid characters',
  'Task description must be 5000 valid characters or fewer',
  'Invalid due date',
  'Task not found',
  'Only admins and managers can update task details',
  'Only admins and managers can delete tasks',
  'Provide at least one field to update',
  'You must be a project member to change task status',
  'You can only change the status of tasks assigned to you',
  'You must be a project member to view this task',
  'You must be a project member to view project tasks',
  'Invalid task status transition',
  'Only admins and managers can review submitted work',
  'Task status changed; refresh and try again',
  'Complete blocking tasks before starting work',
  'A task cannot depend on itself',
  'Task dependency would create a cycle',
  'Task dependency already exists',
  'Task dependency not found',
  'Remove task dependencies before deleting this task',
  'Only admins and managers can manage task dependencies',
  'Provide assigneeId or null to unassign the task',
  'Only admins and managers can assign tasks',
  'Limit must be an integer between 1 and 100',
  'Page size must be an integer between 1 and 100',
  'Offset must be a non-negative integer',
  'Offset must be an integer between 0 and 1000000',
  'Search must be 100 valid characters or fewer',
  'Invalid task sort field',
  'Invalid sort direction',
  'You must be a project member to access task comments',
  'Comment content cannot be empty',
  'Comment content must be 1 to 5000 valid characters',
  'Cannot add comments to an archived project',
  'Comment not found',
  'Cannot modify comments in an archived project',
  'You can only modify your own comments',
  'Invalid comment cursor',
  // authorized project and task discussion operations
  'Invalid discussion cursor',
  'Project discussion access denied',
  'Invalid discussion page size',
  'Discussion message not found',
  'Message must be 1 to 5000 valid characters',
  'Invalid mentioned members',
  'Mentions must be project members',
  'Mention name and member identity must match',
  'Only project moderators may pin messages',
  'You can only remove your own messages',
  'Reply must target a live root comment',
  'Too many mentioned members',
  'Comment has been removed',
  'Moderator permission required',
  'Cannot pin removed comments',
  'Report reason must be 5 to 500 valid characters',
  'Cannot report removed comments',
  // subtasks, checklists, activity, and analytics
  'Invalid activity page size',
  'Invalid activity cursor',
  'Insufficient permission to modify this checklist',
  'Checklist content must be 1 to 500 characters',
  'Invalid checklist position',
  'Checklist limit reached',
  'Checklist item not found',
  'Invalid completion value',
  'Invalid checklist order',
  'Checklist order must contain every item exactly once',
  'Parent task not found',
  'Subtasks cannot have subtasks',
  'Task is not a subtask',
  'Subtask has child tasks',
  'You must be a project member to view analytics',
  'Employees can view only their own analytics',
  'Employee not found',
  // AI Project Planner
  'AI Project Planner is disabled',
  'Only admins and project managers can use AI planning',
  'AI planning is unavailable for archived projects',
  'You must be a project member to use AI planning',
  'Invalid planner document',
  'Planning draft not found',
  'Approved planning drafts cannot be changed',
  'Planning draft version changed; refresh and try again',
  'Planning draft was already approved',
  'Invalid approval idempotency key',
  'Planning draft must contain at least one task',
  'Planning draft has an active AI job',
  'Approval idempotency key is already in use',
  'Concurrent planning update detected; refresh and try again',
  'Invalid planning draft page size',
  'Invalid AI planning idempotency key',
  'AI planning privacy acknowledgement is required',
  'A refinement instruction is required',
  'AI planning idempotency key was used with a different request',
  'Organization already has an active AI planning job',
  'Planning draft version is unavailable',
  'AI planning job not found',
  'Invalid AI planning job page size',
  'AI planner user daily limit reached',
  'AI planner organization daily limit reached',
  'AI planner global daily limit reached',
  'Invalid or oversized AI planning context',
  'Real AI provider accepts only the approved synthetic demonstration',
  'Invalid AI planning provider input',
  'Planning context exceeds the AI provider size limit',
  'AI provider returned an empty plan',
  'ADD action cannot remove or modify existing tasks',
  'ADD action cannot remove existing dependencies',
  'ADD action must include at least one new root task',
  'AI planning verification failed',
  // GitHub App integration
  'Invalid GitHub analytics arguments',
  'Insufficient permission to view GitHub analytics',
  'GitHub integration is disabled',
  'Only organization admins can connect GitHub',
  'Invalid or expired GitHub connection attempt',
  'GitHub installation could not be verified',
  'GitHub installation is already connected',
  'GitHub permissions do not match the approved read-only scope',
  'GitHub repository access could not be verified',
  'GitHub connection not found',
  'GitHub repository not found',
  'Only admins and project managers can link GitHub repositories',
  'GitHub repository is not connected to this project',
  // notifications.service.ts and notifications-cursor.ts
  'Notification recipient must belong to the organization',
  'Notification not found',
  'Invalid notification cursor',
]);

/** HttpException statuses that may reach clients, with their public code. */
const STATUS_POLICY: ReadonlyMap<number, { code: string; fallback: string }> =
  new Map([
    [400, { code: 'BAD_REQUEST', fallback: 'Bad request' }],
    [401, { code: 'UNAUTHENTICATED', fallback: 'Unauthorized' }],
    [403, { code: 'FORBIDDEN', fallback: 'Forbidden' }],
    [404, { code: 'NOT_FOUND', fallback: 'Not found' }],
    [409, { code: 'CONFLICT', fallback: 'Conflict' }],
  ]);

/**
 * Errors that are not HttpExceptions: created by Apollo/graphql-js or by
 * GqlThrottlerGuard. Their original messages can echo client input or schema
 * hints ("Did you mean ..."), so production always replaces the message with a
 * fixed text for the code. Any other code is masked.
 */
const FIXED_MESSAGE_BY_CODE: ReadonlyMap<string, string> = new Map([
  ['TOO_MANY_REQUESTS', 'Too many requests, please try again later'],
  ['GRAPHQL_PARSE_FAILED', 'Invalid GraphQL query'],
  ['GRAPHQL_VALIDATION_FAILED', 'GraphQL validation failed'],
  ['BAD_USER_INPUT', 'Invalid input'],
  ['BAD_REQUEST', 'Bad request'],
  ['OPERATION_RESOLUTION_FAILURE', 'Operation could not be resolved'],
]);

const VALIDATION_MESSAGE = 'Bad Request Exception';

/**
 * Returns the exception that was thrown inside the resolver.
 * Deliberately not using `instanceof GraphQLError`: `graphql` can be loaded
 * twice (ESM and CJS) and that check then silently fails.
 */
function unwrapOriginalError(error: unknown): unknown {
  if (typeof error === 'object' && error !== null && 'originalError' in error) {
    const inner = (error as { originalError?: unknown }).originalError;
    if (inner) return inner;
  }
  return error;
}

/** Existing behaviour, kept byte-for-byte outside production. */
function legacyFormat(formatted: GraphQLFormattedError): GraphQLFormattedError {
  const extensions = { ...formatted.extensions } as Record<string, unknown>;
  delete extensions.stacktrace;
  return { ...formatted, extensions };
}

function masked(): GraphQLFormattedError {
  return {
    message: 'Internal server error',
    extensions: { code: 'INTERNAL_SERVER_ERROR' },
  };
}

/**
 * Production log line for a suppressed message: HTTP status, category and a
 * count only. Never the exception message or response body (they can contain
 * submitted values), never the path (it can contain client-chosen aliases).
 * The structured logger adds the current request correlation ID.
 */
function logSuppressed(status: number, category: string, count: number): void {
  logger.warn(
    `Suppressed GraphQL error detail (status=${status}, category=${category}, count=${count})`,
  );
}

function responseMessage(exception: HttpException): unknown {
  const response = exception.getResponse();
  return typeof response === 'string'
    ? response
    : (response as { message?: unknown } | null)?.message;
}

function fromHttpException(
  formatted: GraphQLFormattedError,
  exception: HttpException,
): GraphQLFormattedError | null {
  const status = exception.getStatus();
  const policy = STATUS_POLICY.get(status);
  if (!policy) return null; // any other status (418, 413, 422, 5xx, ...) is masked

  const raw = responseMessage(exception);
  const base = { path: formatted.path, locations: formatted.locations };

  if (status === 400) {
    // Validation failures. Message text is never trusted (it can be custom or
    // contain submitted values): feedback is generated from the structured
    // failures recorded by SafeValidationPipe, for approved fields and
    // constraints only (see safe-validation.ts).
    const failures = recordedValidationFailures(exception);
    if (failures) {
      const { messages, unverified } = describeValidationFailures(failures);
      if (unverified > 0) {
        logSuppressed(status, 'unverified_validation_failure', unverified);
      }
      return {
        message: VALIDATION_MESSAGE,
        ...base,
        extensions: { code: policy.code, validationErrors: messages },
      };
    }
    // A message list that did not come from SafeValidationPipe (a plain
    // ValidationPipe, or code throwing BadRequestException([...])): its text
    // cannot be verified, so only the fixed fallback is returned.
    if (Array.isArray(raw) && raw.length > 0) {
      logSuppressed(status, 'untrusted_validation_source', raw.length);
      return {
        message: VALIDATION_MESSAGE,
        ...base,
        extensions: {
          code: policy.code,
          validationErrors: [VALIDATION_FALLBACK],
        },
      };
    }
  }

  if (typeof raw === 'string' && PUBLIC_ERROR_MESSAGES.has(raw)) {
    return { message: raw, ...base, extensions: { code: policy.code } };
  }

  // Expected status, but the message was not intended for clients.
  logSuppressed(status, 'non_public_message', 1);
  return {
    message: policy.fallback,
    ...base,
    extensions: { code: policy.code },
  };
}

function fromKnownCode(
  formatted: GraphQLFormattedError,
): GraphQLFormattedError | null {
  const code = formatted.extensions?.code;
  if (typeof code !== 'string') return null;
  const fixed = FIXED_MESSAGE_BY_CODE.get(code);
  if (!fixed) return null;
  return {
    message: fixed,
    path: formatted.path,
    locations: formatted.locations,
    extensions: { code },
  };
}

/**
 * Apollo `formatError` implementation.
 *
 * Production output is built from scratch and only ever contains
 * `message`, `path`, `locations` and `extensions.code` (plus
 * `extensions.validationErrors` for validation failures). `originalError`,
 * `status`, stack traces and raw exception messages are never copied.
 * Outside production the previous behaviour is unchanged.
 */
export function formatGraphQLError(
  formatted: GraphQLFormattedError,
  error: unknown,
  isProduction: boolean,
): GraphQLFormattedError {
  if (!isProduction) return legacyFormat(formatted);

  const original = unwrapOriginalError(error);
  if (original instanceof HttpException) {
    return fromHttpException(formatted, original) ?? masked();
  }

  return fromKnownCode(formatted) ?? masked();
}
