import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { validateVerifierEnv } from '../config/env.validation.js';
import { AiPlanningVerificationModule } from './ai-planning-verification.module.js';

@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      validate: validateVerifierEnv,
    }),
    AiPlanningVerificationModule,
  ],
})
export class AiPlanningVerifierAppModule {}
