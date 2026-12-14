import { BadRequestException } from '@nestjs/common';
import { validAttachmentIds } from './discussion-attachment-policy.js';

/** Keep GraphQL attachment creation disabled alongside the development-only HTTP API. */
export function discussionAttachmentsEnabled(): boolean {
  return process.env.NODE_ENV === 'development' && process.env.DISCUSSION_ATTACHMENTS_ENABLED === 'true';
}

export function selectedDiscussionAttachments(value: unknown): string[] {
  const ids = value === undefined || value === null ? [] : value;
  if (!validAttachmentIds(ids) || (ids.length > 0 && !discussionAttachmentsEnabled())) {
    throw new BadRequestException('Invalid attachment selection');
  }
  return [...ids];
}
