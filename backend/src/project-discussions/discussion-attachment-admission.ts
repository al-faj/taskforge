import { randomUUID } from 'node:crypto';
import type { Redis } from 'ioredis';

const LEASE_MS = 300_000;

export const ATTACHMENT_ADMISSION_LUA = `
local time = redis.call('TIME')
local now = tonumber(time[1]) * 1000
  + math.floor(tonumber(time[2]) / 1000)

local active = KEYS[1]
local rate = KEYS[2]
local user = ARGV[1]
local member = ARGV[2]
local lease = tonumber(ARGV[3])
local rateLimit = tonumber(ARGV[4])

redis.call('ZREMRANGEBYSCORE', active, '-inf', now)
redis.call('ZREMRANGEBYSCORE', rate, '-inf', now - 60000)

if redis.call('ZCARD', active) >= 2 then
  return 0
end

for _, entry in ipairs(redis.call('ZRANGE', active, 0, -1)) do
  if string.sub(entry, 1, string.len(user) + 1) == user .. ':' then
    return 0
  end
end

if redis.call('ZCARD', rate) >= rateLimit then
  return 0
end

redis.call('ZADD', active, now + lease, member)
redis.call('PEXPIRE', active, lease + 1000)
redis.call('ZADD', rate, now, member)
redis.call('PEXPIRE', rate, 65000)

return 1
`;

type Direction = 'upload' | 'download';

export class DiscussionAttachmentAdmission {
  constructor(
    private readonly redis: Pick<Redis, 'eval' | 'zrem'>,
  ) {}

  async acquire(
    direction: Direction,
    userId: string,
  ): Promise<{ release: () => Promise<void> } | null> {
    if (
      !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u.test(userId) ||
      (direction !== 'upload' && direction !== 'download')
    ) {
      throw new Error('Invalid attachment admission request');
    }

    const prefix = `taskforge:attachments:{admission-v1}:${direction}`;
    const active = `${prefix}:active`;
    const rate = `${prefix}:rate:${userId}`;
    const member = `${userId}:${randomUUID()}`;

    const result = await this.redis.eval(
      ATTACHMENT_ADMISSION_LUA,
      2,
      active,
      rate,
      userId,
      member,
      LEASE_MS,
      direction === 'upload' ? 10 : 30,
    );

    if (result === 0) return null;
    if (result !== 1) {
      throw new Error('Attachment admission unavailable');
    }

    return {
      release: async () => {
        await this.redis.zrem(active, member);
      },
    };
  }
}
