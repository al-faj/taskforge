import { Module } from '@nestjs/common';
import { PrismaModule } from '../prisma/prisma.module.js';
import { GlobalSearchResolver } from './global-search.resolver.js';
import { GlobalSearchService } from './global-search.service.js';

@Module({
  imports: [PrismaModule],
  providers: [
    GlobalSearchResolver,
    GlobalSearchService,
  ],
})
export class GlobalSearchModule {}
