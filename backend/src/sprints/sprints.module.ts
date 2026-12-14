import { Module } from '@nestjs/common';
import { PrismaModule } from '../prisma/prisma.module.js';
import { SprintsService } from './sprints.service.js';
import { SprintsResolver } from './sprints.resolver.js';

@Module({
  imports: [PrismaModule],
  providers: [SprintsService, SprintsResolver],
})
export class SprintsModule {}
