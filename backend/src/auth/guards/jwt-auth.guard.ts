import { PrismaService } from '../../prisma/prisma.service.js';
import { isCurrentAuthVersion } from '../auth-version.js';
import {
  CanActivate,
  ExecutionContext,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { GqlExecutionContext } from '@nestjs/graphql';
import { JwtService } from '@nestjs/jwt';

@Injectable()
export class JwtAuthGuard implements CanActivate {
  constructor(
    private jwt: JwtService,
    private readonly prisma: PrismaService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const req = GqlExecutionContext.create(context).getContext().req;

    const header: string | undefined = req.headers?.authorization;
    const [type, token, ...extra] = header?.split(' ') ?? [];

    if (type !== 'Bearer' || !token) {
      throw new UnauthorizedException('Missing access token');
    }

    if (extra.length > 0) {
      throw new UnauthorizedException('Invalid or expired access token');
    }

    try {
      const payload = await this.jwt.verifyAsync<{ sub?: unknown; av?: unknown }>(
        token,
        { algorithms: ['HS256'] },
      );

      if (typeof payload?.sub !== 'string' || payload.sub.trim().length === 0) {
        throw new UnauthorizedException('Invalid or expired access token');
      }

      if (!await isCurrentAuthVersion(
        this.prisma,
        payload.sub,
        payload.av,
      )) {
        throw new UnauthorizedException(
          'Invalid or expired access token',
        );
      }

      req.user = { id: payload.sub };
      return true;
    } catch {
      throw new UnauthorizedException('Invalid or expired access token');
    }
  }
}