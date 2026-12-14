import { describe, expect, it } from 'vitest'
import { parseAttachmentList, validateDiscussionFile } from './discussion-attachment-api'
const id = '11111111-1111-4111-8111-111111111111'
const parentId = '22222222-2222-4222-8222-222222222222'
const row = { id, parentId, fileName: 'file.png', contentType: 'image/png', sizeBytes: 10, slot: 1 }
describe('discussion attachment client policy', () => {
  it('accepts supported file metadata', () => { expect(validateDiscussionFile(new File(['x'], 'photo.png', { type: 'image/png' }))).toBeNull() })
  it('rejects mismatched type and empty files', () => { expect(validateDiscussionFile(new File(['x'], 'photo.png', { type: 'text/plain' }))).not.toBeNull(); expect(validateDiscussionFile(new File([], 'photo.png', { type: 'image/png' }))).not.toBeNull() })
  it('rejects unsupported Office formats and unsafe names', () => { expect(validateDiscussionFile(new File(['x'], 'doc.docx', { type: 'application/zip' }))).not.toBeNull(); expect(validateDiscussionFile(new File(['x'], '.hidden.txt', { type: 'text/plain' }))).not.toBeNull() })
  it('projects metadata only and rejects unexpected parent or duplicate ID', () => { expect(parseAttachmentList({ items: [{ ...row, objectKey: 'secret' }] }, [parentId])).toEqual([row]); expect(() => parseAttachmentList({ items: [row] }, [id])).toThrow(); expect(() => parseAttachmentList({ items: [row, row] }, [parentId])).toThrow() })
})
