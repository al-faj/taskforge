import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createGitHubAppJwt } from './github-app-jwt.js';
import { decodeGitHubPrivateKey } from './github-integration.config.js';
import { verifyGitHubWebhookSignature } from './github-webhook-signature.js';

@Injectable()
export class GitHubSecurityService {
  constructor(private readonly config: ConfigService) {}

  isEnabled(): boolean {
    return this.config.get<string>('GITHUB_INTEGRATION_ENABLED') === 'true';
  }

  createAppJwt(now?: Date): string {
    this.assertEnabled();
    return createGitHubAppJwt({
      // GitHub accepts either identifier and recommends the client ID as iss.
      issuer: this.required('GITHUB_APP_CLIENT_ID'),
      privateKey: decodeGitHubPrivateKey(
        this.required('GITHUB_APP_PRIVATE_KEY_BASE64'),
      ),
      now,
    });
  }

  verifyWebhook(rawBody: Buffer, signatureHeader: unknown): boolean {
    this.assertEnabled();
    return verifyGitHubWebhookSignature(
      rawBody,
      signatureHeader,
      this.required('GITHUB_WEBHOOK_SECRET'),
    );
  }

  private assertEnabled(): void {
    if (!this.isEnabled()) {
      throw new Error('GitHub integration is disabled');
    }
  }

  private required(key: string): string {
    const value = this.config.get<string>(key);
    if (typeof value !== 'string' || value.length === 0) {
      // Startup validation should make this unreachable. Keep the runtime path
      // fail-closed if the service is instantiated outside the normal app.
      throw new Error('GitHub integration configuration is unavailable');
    }
    return value;
  }
}
