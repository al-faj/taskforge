import { Body, Controller, Headers, HttpCode, Post } from '@nestjs/common';
import { AI_N8N_VERIFY_PATH } from './ai-planning.constants.js';
import { AiPlanningWebhookSecurityService } from './ai-planning-webhook-security.js';
import type { AiSignedEnvelope } from './ai-planning-webhook-security.js';
import { AiPlanningDispatchService } from './ai-planning-dispatch.service.js';

@Controller()
export class AiPlanningVerificationController {
  constructor(
    private readonly security: AiPlanningWebhookSecurityService,
    private readonly dispatch: AiPlanningDispatchService,
  ) {}

  @Post(AI_N8N_VERIFY_PATH)
  @HttpCode(200)
  async verify(
    @Headers('authorization') authorization: string | undefined,
    @Body() envelope: unknown,
  ) {
    const verified = await this.security.verify(authorization, envelope);
    const dispatchBy = await this.dispatch.authorize(
      (envelope as AiSignedEnvelope).nonce,
      verified.input,
    );
    return { ...verified, dispatchBy };
  }
}
