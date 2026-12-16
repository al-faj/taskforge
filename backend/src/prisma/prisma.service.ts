import { Injectable, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { PrismaClient } from '@prisma/client';
import { connectDatabaseAtStartup } from './database-startup.js';
import { withDatabasePoolLimits } from '../config/runtime-tuning.js';

@Injectable()
export class PrismaService
  extends PrismaClient
  implements OnModuleInit, OnModuleDestroy
{
  constructor() {
    const databaseUrl = process.env.DATABASE_URL;
    super(
      databaseUrl
        ? { datasourceUrl: withDatabasePoolLimits(databaseUrl) }
        : undefined,
    );
  }

  async onModuleInit() {
    await connectDatabaseAtStartup(() => this.$connect());
  }

  async onModuleDestroy() {
    await this.$disconnect();
  }
}
