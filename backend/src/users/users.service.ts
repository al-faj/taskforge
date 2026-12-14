import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service.js';

@Injectable()
export class UsersService {
  constructor(private prisma: PrismaService) {}

  findByEmail(email: string) {
    return this.prisma.user.findUnique({ where: { email } });
  }

  findById(id: string) {
    return this.prisma.user.findUnique({ where: { id } });
  }

  create(
    tx: Prisma.TransactionClient,
    data: { name: string; email: string; passwordHash: string },
  ) {
    return tx.user.create({
      data: {
        ...data,
        emailVerificationRequired: true,
      },
    });
  }
}
