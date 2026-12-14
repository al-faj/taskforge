import { afterEach, describe, expect, it, vi } from 'vitest';
import { selectedDiscussionAttachments } from './discussion-attachment-selection.js';
const id = '10000000-0000-4000-8000-000000000009';
afterEach(() => vi.unstubAllEnvs());
describe('attachment selection gate', () => {
  it('preserves ordinary messages when disabled', () => {
    vi.stubEnv('DISCUSSION_ATTACHMENTS_ENABLED', 'false');
    expect(selectedDiscussionAttachments(undefined)).toEqual([]);
    expect(selectedDiscussionAttachments([])).toEqual([]);
  });
  it('does not allow production attachment binding yet', () => {
    vi.stubEnv('NODE_ENV', 'production'); vi.stubEnv('DISCUSSION_ATTACHMENTS_ENABLED', 'true');
    expect(() => selectedDiscussionAttachments([id])).toThrow('Invalid attachment selection');
  });
  it('accepts only unique valid IDs in development', () => {
    vi.stubEnv('NODE_ENV', 'development'); vi.stubEnv('DISCUSSION_ATTACHMENTS_ENABLED', 'true');
    expect(selectedDiscussionAttachments([id])).toEqual([id]);
    expect(() => selectedDiscussionAttachments([id, id])).toThrow('Invalid attachment selection');
    expect(() => selectedDiscussionAttachments(['invalid'])).toThrow('Invalid attachment selection');
  });
});
