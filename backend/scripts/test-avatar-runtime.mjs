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



  const password = 'SyntheticKanbanPassword123!';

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

  const CHANGE = `
    mutation ChangeTaskStatus($input: ChangeTaskStatusInput!) {
      changeTaskStatus(input: $input) {
        id
        organizationId
        projectId
        status
        updatedAt
      }
    }
  `;

  async function loginUser(email) {
    const session = success(
      await graphql(LOGIN, {
        input: { email, password },
      }),
      'login',
    );

    assert.ok(session.accessToken);

    return session;
  }

  async function createWorkspace(name) {
    const email = `${randomUUID()}@example.invalid`;

    const user = success(
      await graphql(REGISTER, {
        input: {
          name: 'Synthetic Workspace Owner',
          email,
          password,
          organizationName: name,
        },
      }),
      'register',
    );

    // Synthetic fixture only: email verification has its own
    // independently verified runtime acceptance suite.

    await prisma.user.update({
      where: { id: user.id },
      data: { emailVerifiedAt: new Date() },
    });

    const membership =
      await prisma.organizationMember.findFirstOrThrow({
        where: {
          userId: user.id,
          role: 'ADMIN',
        },
      });

    return {
      user,
      email,
      organizationId: membership.organizationId,
    };
  }


  stage = 'isolated avatar fixtures';

  const owner = await createWorkspace('Synthetic Avatar Owner');
  const outsider = await createWorkspace('Synthetic Avatar Outsider');

  const ownerSession = await loginUser(owner.email);
  const outsiderSession = await loginUser(outsider.email);

  const base = (await app.getUrl()) + '/account/avatar';

  const { default: sharp } = await import('sharp');

  const image = await sharp({
    create: {
      width: 256,
      height: 256,
      channels: 3,
      background: '#345678',
    },
  }).png().toBuffer();

  async function request(path, token, method = 'GET', body) {
    return fetch(base + path, {
      method,
      headers: {
        ...(token ? { authorization: `Bearer ${token}` } : {}),
        ...(body ? { 'content-type': 'image/png' } : {}),
      },
      ...(body ? { body } : {}),
      signal: AbortSignal.timeout(15000),
    });
  }

  const target = '/' + owner.user.id;

  stage = 'unauthenticated access';

  assert.equal((await request(target)).status, 401);

  console.log('PASS: Unauthenticated access denied');

  stage = 'valid upload';

  const uploaded = await request(
    '', ownerSession.accessToken, 'POST', image,
  );

  assert.equal(uploaded.status, 200);

  const original = await uploaded.json();

  assert.ok(original.avatarVersion);

  console.log('PASS: Actual image upload');

  stage = 'own photo access';

  const own = await request(target, ownerSession.accessToken);

  assert.equal(own.status, 200);
  assert.equal(own.headers.get('content-type'), 'image/webp');
  assert.ok(own.headers.get('cache-control')?.includes('no-store'));

  const originalBytes = Buffer.from(await own.arrayBuffer());

  const metadata = await sharp(originalBytes).metadata();

  assert.equal(metadata.width, 256);
  assert.equal(metadata.height, 256);
  assert.ok(originalBytes.length <= 131072);

  console.log('PASS: Own photo, WebP and private caching');

  stage = 'cross-tenant access';

  assert.equal(
    (await request(target, outsiderSession.accessToken)).status,
    404,
  );

  console.log('PASS: Cross-organization access denied');

  stage = 'shared organization access';

  const membership = await prisma.organizationMember.create({
    data: {
      organizationId: owner.organizationId,
      userId: outsider.user.id,
      role: 'EMPLOYEE',
    },
  });

  const shared = await request(
    target, outsiderSession.accessToken,
  );

  assert.equal(shared.status, 200);

  console.log('PASS: Authorized team member access');

  stage = 'membership revocation';

  // Only removes the synthetic membership created above
  // inside this new disposable QA database.

  await prisma.organizationMember.delete({
    where: { id: membership.id },
  });

  assert.equal(
    (await request(target, outsiderSession.accessToken)).status,
    404,
  );

  console.log('PASS: Access revoked after membership removal');

  stage = 'invalid image rejection';

  const invalid = await request(
    '', ownerSession.accessToken,
    'POST', Buffer.from('not an image'),
  );

  assert.equal(invalid.status, 400);

  console.log('PASS: Invalid image rejected');

  stage = 'oversized upload rejection';

  const oversized = await request(
    '', ownerSession.accessToken,
    'POST', Buffer.alloc(2 * 1024 * 1024 + 1),
  );

  assert.equal(oversized.status, 413);

  console.log('PASS: Oversized image rejected');

  stage = 'photo replacement';

  const replacement = await sharp({
    create: {
      width: 256,
      height: 256,
      channels: 3,
      background: '#876543',
    },
  }).png().toBuffer();

  const replaced = await request(
    '', ownerSession.accessToken, 'POST', replacement,
  );

  assert.equal(replaced.status, 200);

  const updated = await replaced.json();

  assert.ok(updated.avatarVersion);
  assert.notEqual(updated.avatarVersion, original.avatarVersion);

  const latest = await request(target, ownerSession.accessToken);

  assert.equal(latest.status, 200);

  assert.ok(
    !originalBytes.equals(Buffer.from(await latest.arrayBuffer())),
  );

  console.log('PASS: Photo replacement and version rotation');

  stage = 'photo removal';

  const removed = await request(
    '/remove', ownerSession.accessToken, 'POST',
  );

  assert.equal(removed.status, 200);
  assert.equal((await removed.json()).avatarVersion, null);

  assert.equal(
    (await request(target, ownerSession.accessToken)).status,
    404,
  );

  console.log('PASS: Photo removal');

  console.log('PASS: ACTUAL AVATAR SECURITY RUNTIME');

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
