import {
  BadRequestException,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { validateSync } from 'class-validator';
import { PrismaService } from '../prisma/prisma.service.js';
import {
  hashPassword,
  verifyPassword,
} from '../auth/password.util.js';
import {
  UpdateProfileInput,
  ChangePasswordInput,
  SignOutAllDevicesInput,
} from './dto/account.input.js';

const publicProfile = {
  id: true,
  name: true,
  email: true,
  createdAt: true,
} as const;

@Injectable()
export class AccountService {
  constructor(private readonly prisma: PrismaService) {}

  async updateProfile(
    userId: string,
    input: UpdateProfileInput,
  ) {
    const validated = Object.assign(
      new UpdateProfileInput(),
      input,
    );

    if (validateSync(validated).length > 0) {
      throw new BadRequestException('Invalid profile name');
    }

    return this.prisma.user.update({
      where: { id: userId },
      data: { name: validated.name.trim() },
      select: publicProfile,
    });
  }

  private async authenticate(
    userId: string,
    password: string,
  ) {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: {
        id: true,
        passwordHash: true,
        authVersion: true,
      },
    });

    if (
      !user ||
      !await verifyPassword(password, user.passwordHash)
    ) {
      throw new UnauthorizedException(
        'Invalid email or password',
      );
    }

    return user;
  }

  private async invalidateSessions(
    user: {
      id: string;
      passwordHash: string;
      authVersion: number;
    },
    newHash?: string,
  ): Promise<boolean> {
    return this.prisma.$transaction(async tx => {
      // Optimistic concurrency check prevents an older password
      // snapshot from overwriting a concurrent password change.
      const updated = await tx.user.updateMany({
        where: {
          id: user.id,
          passwordHash: user.passwordHash,
          authVersion: user.authVersion,
        },
        data: {
          authVersion: { increment: 1 },
          ...(newHash === undefined
            ? {}
            : { passwordHash: newHash }),
        },
      });

      if (updated.count !== 1) {
        throw new UnauthorizedException(
          'Invalid or expired access token',
        );
      }

      await tx.refreshToken.deleteMany({
        where: { userId: user.id },
      });

      // Invalidate outstanding recovery links as well.
      await tx.passwordResetToken.deleteMany({
        where: { userId: user.id },
      });

      return true;
    });
  }

  async changePassword(
    userId: string,
    input: ChangePasswordInput,
  ): Promise<boolean> {
    const validated = Object.assign(
      new ChangePasswordInput(),
      input,
    );

    if (validateSync(validated).length > 0) {
      throw new BadRequestException('Invalid new password');
    }

    const user = await this.authenticate(
      userId,
      validated.currentPassword,
    );

    if (
      validated.currentPassword === validated.newPassword
    ) {
      throw new BadRequestException(
        'Invalid new password',
      );
    }

    const newHash = await hashPassword(
      validated.newPassword,
    );

    return this.invalidateSessions(user, newHash);
  }

  async signOutAllDevices(
    userId: string,
    input: SignOutAllDevicesInput,
  ): Promise<boolean> {
    const validated = Object.assign(
      new SignOutAllDevicesInput(),
      input,
    );

    if (validateSync(validated).length > 0) {
      throw new BadRequestException('Invalid email or password');
    }

    const user = await this.authenticate(
      userId,
      validated.password,
    );

    return this.invalidateSessions(user);
  }
}
