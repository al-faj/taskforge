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


  const email = `${randomUUID()}@example.invalid`;
  const password = 'SyntheticVerification123!';

  const REGISTER = `
    mutation Register($input: RegisterInput!) {
      register(input: $input) { id email }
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

  const RESEND = `
    mutation RequestEmailVerification($input: ForgotPasswordInput!) {
      requestEmailVerification(input: $input)
    }
  `;

  const STATUS = `query { emailVerified }`;

  stage = 'new registration';

  const registered = success(
    await graphql(REGISTER, {
      input: {
        name: 'Synthetic Verification User',
        email,
        password,
        organizationName: 'Synthetic Workspace',
      },
    }),
    'register',
  );

  const account = await prisma.user.findUniqueOrThrow({
    where: { id: registered.id },
  });

  assert.equal(account.emailVerificationRequired, true);
  assert.equal(account.emailVerifiedAt, null);

  console.log('PASS: New signup requires email verification');

  stage = 'unverified login enforcement';

  const incorrect = await graphql(LOGIN, {
    input: { email, password: 'IncorrectPassword123!' },
  });

  denied(incorrect);

  assert.ok(!incorrect.errors.some(
    error => error.message === 'Email verification required',
  ));

  const pending = await graphql(LOGIN, {
    input: { email, password },
  });

  denied(pending);

  assert.ok(pending.errors.some(
    error => error.message === 'Email verification required',
  ));

  assert.equal(await prisma.refreshToken.count({
    where: { userId: account.id },
  }), 0);

  console.log('PASS: Unverified users cannot receive login sessions');

  stage = 'automatic background verification email';

  let message;

  for (let attempt = 0; attempt < 60; attempt++) {
    message = delivered.find(item => item.to === email);

    if (message) break;

    await sleep(250);
  }

  assert.ok(message);

  const match = message.text.match(
    /https:\/\/taskforge\.example\.invalid\/verify-email#token=([a-f0-9]{64})/,
  );

  assert.ok(match);

  const token = match[1];

  console.log('PASS: Signup automatically enqueues verification email');

  stage = 'resend and enumeration protection';

  for (const address of [email, 'unknown@example.invalid']) {
    assert.equal(success(
      await graphql(RESEND, {
        input: { email: address },
      }),
      'requestEmailVerification',
    ), true);
  }

  console.log('PASS: Resend returns a generic result');

  stage = 'verification authorization';

  denied(await graphql(STATUS, {}, null));

  denied(await graphql(VERIFY, {
    input: {
      token,
      password: 'IncorrectPassword123!',
    },
  }));

  const unverified = await prisma.user.findUniqueOrThrow({
    where: { id: account.id },
  });

  assert.equal(unverified.emailVerifiedAt, null);

  console.log('PASS: Incorrect password cannot verify account');

  stage = 'successful email verification';

  assert.equal(success(
    await graphql(VERIFY, {
      input: { token, password },
    }),
    'verifyEmail',
  ), true);

  denied(await graphql(VERIFY, {
    input: { token, password },
  }));

  assert.equal(await prisma.emailVerificationToken.count({
    where: { userId: account.id },
  }), 0);

  console.log('PASS: Email verified and token consumed exactly once');

  stage = 'verified user authentication';

  const session = success(
    await graphql(LOGIN, {
      input: { email, password },
    }),
    'login',
  );

  assert.equal(session.user.id, account.id);

  assert.equal(success(
    await graphql(STATUS, {}, session.accessToken),
    'emailVerified',
  ), true);

  console.log('PASS: Verified user can log in');

  stage = 'legacy account compatibility';

  const legacy = await prisma.user.create({
    data: {
      name: 'Legacy Synthetic User',
      email: `${randomUUID()}@example.invalid`,
      passwordHash: await hashPassword(password),
    },
  });

  const legacySession = success(
    await graphql(LOGIN, {
      input: { email: legacy.email, password },
    }),
    'login',
  );

  assert.equal(legacySession.user.id, legacy.id);

  assert.equal(success(
    await graphql(STATUS, {}, legacySession.accessToken),
    'emailVerified',
  ), false);

  console.log('PASS: Legacy accounts retain access without false verification');

  console.log('PASS: EMAIL VERIFICATION END-TO-END RUNTIME');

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
