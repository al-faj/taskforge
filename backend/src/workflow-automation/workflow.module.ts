import { Module } from '@nestjs/common';

import {
  AuthModule,
} from '../auth/auth.module.js';

import {
  PrismaModule,
} from '../prisma/prisma.module.js';

import {
  WorkflowResolver,
} from './workflow.resolver.js';

@Module({
  imports: [
    AuthModule,
    PrismaModule,
  ],
  providers: [
    WorkflowResolver,
  ],
})
export class WorkflowModule {}
