import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdtempSync, rmdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';

const databaseUrl = process.env.TASKFORGE_RAG_QA_DATABASE_URL;
const redisPort = process.env.TASKFORGE_RAG_QA_REDIS_PORT;
const redisPassword = process.env.TASKFORGE_RAG_QA_REDIS_PASSWORD;

const db = new URL(databaseUrl);

assert.equal(db.protocol, 'postgresql:');
assert.equal(db.hostname, '127.0.0.1');
assert.equal(db.username, 'rag_qa');
assert.equal(db.pathname, '/taskforge_rag_qa');
assert.equal(process.env.DATABASE_URL, databaseUrl);
assert.ok(db.port);
assert.match(redisPassword, /^[a-f0-9]{48}$/);
assert.ok(Number(redisPort) > 0 && Number(redisPort) <= 65535);

// Do not load existing production credentials.
for (const name of Object.keys(process.env)) {
  if (!['PATH', 'HOME', 'LANG', 'TZ'].includes(name)) {
    delete process.env[name];
  }
}

Object.assign(process.env, {
  NODE_ENV: 'test',
  DATABASE_URL: databaseUrl,
  DATABASE_URL_UNPOOLED: databaseUrl,
  JWT_ACCESS_SECRET: randomBytes(48).toString('hex'),
  REDIS_HOST: '127.0.0.1',
  REDIS_PORT: redisPort,
  REDIS_PASSWORD: redisPassword,
  REDIS_TLS: 'false',
  FRONTEND_URL: 'https://taskforge.example.invalid',
  AI_PLANNER_PROVIDER: 'disabled',
  AI_ASSISTANT_ENABLED: 'false',
  WORKFLOW_AUTOMATION_ENABLED: 'false',
  GITHUB_INTEGRATION_ENABLED: 'false',
  GITHUB_WEBHOOK_ENABLED: 'false',
});

const originalDirectory = process.cwd();
const isolatedDirectory = mkdtempSync(
  join(tmpdir(), 'email-verification-runtime-'),
);

process.chdir(isolatedDirectory);

let app;
let worker;
let stage = 'runtime imports';

const delivered = [];

try {
  await import('reflect-metadata');

  const { NestFactory } = await import('@nestjs/core');

  const { EmailService } =
    await import('../dist/email/email.service.js');

  // Capture synthetic email inside this isolated process.
  // Never contact SMTP, Brevo or another external provider.
  EmailService.prototype.send = async function (message) {
    delivered.push(message);
  };

  const { AppModule } =
    await import('../dist/app.module.js');

  const { QueuesWorkerModule } =
    await import('../dist/queues/queues-worker.module.js');

  const { PrismaService } =
    await import('../dist/prisma/prisma.service.js');

  const { SafeValidationPipe } =
    await import('../dist/common/graphql/safe-validation.js');

  const { hashPassword } =
    await import('../dist/auth/password.util.js');

  stage = 'actual API startup';

  app = await NestFactory.create(AppModule, {
    logger: ['error', 'warn'],
    abortOnError: false,
  });

  app.useGlobalPipes(new SafeValidationPipe({
    whitelist: true,
    forbidNonWhitelisted: true,
    transform: true,
  }));

  await app.listen(0, '127.0.0.1');

  const endpoint = `${await app.getUrl()}/graphql`;

  console.log('PASS: Actual NestJS API startup');

  stage = 'actual worker startup';

  worker = await NestFactory.createApplicationContext(
    QueuesWorkerModule,
    {
      logger: ['error', 'warn'],
      abortOnError: false,
    },
  );

  console.log('PASS: Actual BullMQ worker startup');

  const prisma = app.get(PrismaService);

  async function graphql(query, variables, token) {
    const response = await fetch(endpoint, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        ...(token ? { authorization: `Bearer ${token}` } : {}),
      },
      body: JSON.stringify({ query, variables }),
      signal: AbortSignal.timeout(15000),
    });

    return response.json();
  }

  function success(result, field) {
    assert.ok(!result.errors?.length);
    assert.ok(result.data?.[field] != null);
    return result.data[field];
  }

  function denied(result) {
    assert.ok(result.errors?.length);
  }



  const { randomBytes, createHash } = await import('node:crypto');

  const password = 'SyntheticInvitation123!';
  const ownerEmail = `${randomUUID()}@example.invalid`;
  const invitedEmail = `${randomUUID()}@example.invalid`;

  const REGISTER = `
    mutation Register($input: RegisterInput!) {
      register(input: $input) { id email }
    }
  `;

  const REGISTER_INVITED = `
    mutation RegisterWithInvitation(
      $input: RegisterWithInvitationInput!
    ) {
      registerWithInvitation(input: $input) { id email }
    }
  `;

  const LOGIN = `
    mutation Login($input: LoginInput!) {
      login(input: $input) {
        accessToken
        refreshToken
        user { id }
      }
    }
  `;

  const VERIFY = `
    mutation VerifyEmail($input: VerifyEmailInput!) {
      verifyEmail(input: $input)
    }
  `;

  stage = 'synthetic organization creation';

  const owner = success(
    await graphql(REGISTER, {
      input: {
        name: 'Synthetic Owner',
        email: ownerEmail,
        password,
        organizationName: 'Synthetic Invitation Workspace',
      },
    }),
    'register',
  );

  const admin = await prisma.organizationMember.findFirstOrThrow({
    where: {
      userId: owner.id,
      role: 'ADMIN',
    },
  });

  stage = 'synthetic invitation fixture';

  const invitationToken = randomBytes(32).toString('hex');

  const invitation = await prisma.organizationInvitation.create({
    data: {
      organizationId: admin.organizationId,
      email: invitedEmail,
      role: 'EMPLOYEE',
      invitedById: owner.id,
      tokenHash: createHash('sha256')
        .update(invitationToken)
        .digest('hex'),
      expiresAt: new Date(Date.now() + 3600000),
    },
  });

  stage = 'invitation email mismatch protection';

  const wrongEmail = `${randomUUID()}@example.invalid`;

  denied(await graphql(REGISTER_INVITED, {
    input: {
      name: 'Synthetic Employee',
      email: wrongEmail,
      password,
      invitationToken,
    },
  }));

  assert.equal(await prisma.user.count({
    where: { email: wrongEmail },
  }), 0);

  const unchanged =
    await prisma.organizationInvitation.findUniqueOrThrow({
      where: { id: invitation.id },
    });

  assert.equal(unchanged.acceptedAt, null);

  console.log('PASS: Mismatched invitation signup rolls back');

  stage = 'invitation registration';

  const employee = success(
    await graphql(REGISTER_INVITED, {
      input: {
        name: 'Synthetic Employee',
        email: invitedEmail,
        password,
        invitationToken,
      },
    }),
    'registerWithInvitation',
  );

  const account = await prisma.user.findUniqueOrThrow({
    where: { id: employee.id },
  });

  assert.equal(account.emailVerificationRequired, true);
  assert.equal(account.emailVerifiedAt, null);

  const membership =
    await prisma.organizationMember.findUniqueOrThrow({
      where: {
        userId_organizationId: {
          userId: employee.id,
          organizationId: admin.organizationId,
        },
      },
    });

  assert.equal(membership.role, 'EMPLOYEE');

  const accepted =
    await prisma.organizationInvitation.findUniqueOrThrow({
      where: { id: invitation.id },
    });

  assert.ok(accepted.acceptedAt instanceof Date);

  console.log('PASS: Invitation signup creates correct membership');

  stage = 'unverified invited employee login';

  const pending = await graphql(LOGIN, {
    input: { email: invitedEmail, password },
  });

  denied(pending);

  assert.ok(pending.errors.some(
    error => error.message === 'Email verification required',
  ));

  assert.equal(await prisma.refreshToken.count({
    where: { userId: employee.id },
  }), 0);

  console.log('PASS: Invited employee cannot log in before verification');

  stage = 'invitation verification email delivery';

  let message;

  for (let attempt = 0; attempt < 60; attempt++) {
    message = delivered.find(item => item.to === invitedEmail);

    if (message) break;

    await sleep(250);
  }

  assert.ok(message);

  const match = message.text.match(
    /https:\/\/taskforge\.example\.invalid\/verify-email#token=([a-f0-9]{64})/,
  );

  assert.ok(match);

  console.log('PASS: Invited employee receives verification email');

  stage = 'invited employee verification';

  assert.equal(success(
    await graphql(VERIFY, {
      input: { token: match[1], password },
    }),
    'verifyEmail',
  ), true);

  denied(await graphql(VERIFY, {
    input: { token: match[1], password },
  }));

  stage = 'verified employee login';

  const session = success(
    await graphql(LOGIN, {
      input: { email: invitedEmail, password },
    }),
    'login',
  );

  assert.equal(session.user.id, employee.id);

  assert.equal(success(
    await graphql(
      'query { emailVerified }',
      {},
      session.accessToken,
    ),
    'emailVerified',
  ), true);

  assert.equal(await prisma.organizationMember.count({
    where: {
      userId: employee.id,
      organizationId: admin.organizationId,
      role: 'EMPLOYEE',
    },
  }), 1);

  console.log('PASS: Verified employee retains correct membership');
  console.log('PASS: INVITATION EMAIL VERIFICATION END-TO-END');
} catch (error) {
  console.error(`FAIL: ${stage}`);
  console.error(error.name);
  process.exitCode = 1;
} finally {
  try {
    await worker?.close();
  } finally {
    await app?.close();

    process.chdir(originalDirectory);

    try {
      rmdirSync(isolatedDirectory);
    } catch {
      // Leave the temporary directory untouched if it is not empty.
    }
  }
}
