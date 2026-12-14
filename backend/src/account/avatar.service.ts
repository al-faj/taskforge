import {
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { PrismaService } from '../prisma/prisma.service.js';
import { processAvatar } from './avatar-image.js';

@Injectable()
export class AvatarService {
  constructor(private readonly prisma: PrismaService) {}

  async upload(
    userId: string,
    authVersion: number,
    input: Buffer,
    contentType: string,
  ): Promise<{ avatarVersion: string }> {
    const bytes = await processAvatar(input, contentType);
    const avatarVersion = randomUUID();

    await this.prisma.$transaction(async tx => {
      // Check the current authentication version again after image processing.
      // Updating the user first also serializes replacement/removal operations.
      const updated = await tx.user.updateMany({
        where: {
          id: userId,
          authVersion,
        },
        data: { avatarVersion },
      });

      if (updated.count !== 1) {
        throw new UnauthorizedException(
          'Invalid or expired access token',
        );
      }

      await tx.userAvatar.upsert({
        where: { userId },
        create: {
          userId,
          bytes: new Uint8Array(bytes),
        },
        update: {
          bytes: new Uint8Array(bytes),
        },
      });
    });

    return { avatarVersion };
  }

  async remove(
    userId: string,
    authVersion: number,
  ): Promise<{ avatarVersion: null }> {
    await this.prisma.$transaction(async tx => {
      const updated = await tx.user.updateMany({
        where: {
          id: userId,
          authVersion,
        },
        data: {
          avatarVersion: null,
        },
      });

      if (updated.count !== 1) {
        throw new UnauthorizedException(
          'Invalid or expired access token',
        );
      }

      await tx.userAvatar.deleteMany({
        where: { userId },
      });
    });

    return { avatarVersion: null };
  }

  async read(
    viewerId: string,
    targetId: string,
  ): Promise<Buffer | null> {
    const avatar = await this.prisma.userAvatar.findFirst({
      where: {
        userId: targetId,
        ...(viewerId === targetId
          ? {}
          : {
              user: {
                memberships: {
                  some: {
                    organization: {
                      members: {
                        some: {
                          userId: viewerId,
                        },
                      },
                    },
                  },
                },
              },
            }),
      },
      select: {
        bytes: true,
      },
    });

    return avatar ? Buffer.from(avatar.bytes) : null;
  }
}
