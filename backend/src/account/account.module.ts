import { Module } from '@nestjs/common';
import { PrismaModule } from '../prisma/prisma.module.js';
import { AuthModule } from '../auth/auth.module.js';
import { AccountService } from './account.service.js';
import { AccountResolver } from './account.resolver.js';
import { AvatarService } from './avatar.service.js';
import { AvatarController } from './avatar.controller.js';

@Module({
  imports: [PrismaModule, AuthModule],
  controllers: [AvatarController],
  providers: [AccountService, AccountResolver, AvatarService],
})
export class AccountModule {}
