import {
  BadRequestException,
  ConflictException,
  Controller,
  HttpCode,
  Inject,
  NotFoundException,
  Post,
  Req,
  ServiceUnavailableException,
  UnauthorizedException,
  UnsupportedMediaTypeException,
} from '@nestjs/common';
import type { Request } from 'express';
import {
  GitHubWebhookIngressService,
} from './github-webhook-ingress.service.js';

function singleHeader(
  request: Request,
  name: string,
): string | undefined {
  let found: string | undefined;

  for (let i = 0; i < request.rawHeaders.length; i += 2) {
    if (request.rawHeaders[i]?.toLowerCase() !== name) {
      continue;
    }

    const value = request.rawHeaders[i + 1];

    if (
      found !== undefined ||
      value === undefined ||
      value.includes(',')
    ) {
      return undefined;
    }

    found = value;
  }

  return found;
}

@Controller('github/webhook')
export class GitHubWebhookController {
  constructor(
    @Inject(GitHubWebhookIngressService)
    private readonly ingress: GitHubWebhookIngressService,
  ) {}

  @Post()
  @HttpCode(202)
  async receive(
    @Req() request: Request,
  ): Promise<{ accepted: true }> {
    if (!request.is('application/json')) {
      throw new UnsupportedMediaTypeException(
        'GitHub webhook requires JSON',
      );
    }

    const signature = singleHeader(
      request, 'x-hub-signature-256',
    );

    const deliveryId = singleHeader(
      request, 'x-github-delivery',
    );

    const eventName = singleHeader(
      request, 'x-github-event',
    );

    if (!signature) {
      throw new UnauthorizedException(
        'Invalid GitHub webhook signature',
      );
    }

    if (!deliveryId || !eventName) {
      throw new BadRequestException(
        'Invalid GitHub webhook headers',
      );
    }

    const raw: unknown = request.body;

    const result = await this.ingress.accept(raw, {
      signature,
      deliveryId,
      eventName,
    }).catch(() => {
      // Never expose database errors or private payload details.
      throw new ServiceUnavailableException(
        'GitHub webhook temporarily unavailable',
      );
    });

    switch (result) {
      case 'accepted':
      case 'ignored':
        // Do not expose installation or tenant existence.
        return { accepted: true };

      case 'disabled':
        throw new NotFoundException();

      case 'invalid':
        throw new BadRequestException(
          'Invalid GitHub webhook',
        );

      case 'unauthorized':
        throw new UnauthorizedException(
          'Invalid GitHub webhook signature',
        );

      case 'conflict':
        throw new ConflictException(
          'GitHub webhook delivery conflict',
        );
    }
  }
}
