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
  join(tmpdir(), 'password-recovery-runtime-'),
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

  stage = 'synthetic user creation';

  const email = `${randomUUID()}@example.invalid`;
  const oldPassword = 'SyntheticOldPassword123!';
  const newPassword = 'SyntheticNewPassword456!';

  const account = await prisma.user.create({
    data: {
      name: 'Synthetic Recovery User',
      email,
      passwordHash: await hashPassword(oldPassword),
    },
  });

  const LOGIN = `
    mutation Login($input: LoginInput!) {
      login(input: $input) {
        accessToken
        refreshToken
        user { id }
      }
    }
  `;

  const ME = `query { me { id } }`;

  const FORGOT = `
    mutation ForgotPassword($input: ForgotPasswordInput!) {
      forgotPassword(input: $input)
    }
  `;

  const RESET = `
    mutation ResetPassword($input: ResetPasswordInput!) {
      resetPassword(input: $input)
    }
  `;

  const REFRESH = `
    mutation Refresh($input: RefreshTokenInput!) {
      refresh(input: $input) { accessToken }
    }
  `;

  stage = 'initial authentication';

  const previous = success(
    await graphql(LOGIN, {
      input: { email, password: oldPassword },
    }),
    'login',
  );

  assert.equal(previous.user.id, account.id);

  assert.equal(success(
    await graphql(ME, {}, previous.accessToken),
    'me',
  ).id, account.id);

  console.log('PASS: Existing password authentication');

  stage = 'password reset request';

  assert.equal(success(
    await graphql(FORGOT, {
      input: { email },
    }),
    'forgotPassword',
  ), true);

  stage = 'background recovery email processing';

  let message;

  for (let attempt = 0; attempt < 60; attempt++) {
    message = delivered.find(item => item.to === email);

    if (message) break;

    await sleep(250);
  }

  assert.ok(message);

  const match = message.text.match(
    /https:\/\/taskforge\.example\.invalid\/reset-password#token=([a-f0-9]{64})/,
  );

  assert.ok(match);

  const token = match[1];

  console.log('PASS: Actual Redis queue and worker processed recovery');
  console.log('PASS: Synthetic reset email contains trusted URL');

  stage = 'hashed token storage';

  const stored = await prisma.passwordResetToken.findUnique({
    where: { userId: account.id },
  });

  assert.ok(stored);
  assert.notEqual(stored.tokenHash, token);

  console.log('PASS: Raw recovery token not stored in database');

  stage = 'password reset';

  assert.equal(success(
    await graphql(RESET, {
      input: { token, password: newPassword },
    }),
    'resetPassword',
  ), true);

  const updated = await prisma.user.findUniqueOrThrow({
    where: { id: account.id },
  });

  assert.equal(updated.authVersion, account.authVersion + 1);

  assert.equal(await prisma.refreshToken.count({
    where: { userId: account.id },
  }), 0);

  console.log('PASS: Password reset and session revocation');

  stage = 'old credentials rejection';

  denied(await graphql(ME, {}, previous.accessToken));

  denied(await graphql(REFRESH, {
    input: { refreshToken: previous.refreshToken },
  }));

  denied(await graphql(LOGIN, {
    input: { email, password: oldPassword },
  }));

  console.log('PASS: Old password and old tokens rejected');

  stage = 'reset token replay protection';

  denied(await graphql(RESET, {
    input: { token, password: oldPassword },
  }));

  assert.equal(await prisma.passwordResetToken.count({
    where: { userId: account.id },
  }), 0);

  console.log('PASS: Used reset token cannot be replayed');

  stage = 'new password authentication';

  const current = success(
    await graphql(LOGIN, {
      input: { email, password: newPassword },
    }),
    'login',
  );

  assert.equal(success(
    await graphql(ME, {}, current.accessToken),
    'me',
  ).id, account.id);

  console.log('PASS: New password login successful');
  console.log('PASS: PASSWORD RECOVERY END-TO-END RUNTIME');

  const UPDATE_PROFILE = `
    mutation UpdateProfile($input: UpdateProfileInput!) {
      updateProfile(input: $input) {
        id
        name
        email
        createdAt
      }
    }
  `;

  const CHANGE_PASSWORD = `
    mutation ChangePassword($input: ChangePasswordInput!) {
      changePassword(input: $input)
    }
  `;

  const SIGN_OUT_ALL = `
    mutation SignOutAllDevices($input: SignOutAllDevicesInput!) {
      signOutAllDevices(input: $input)
    }
  `;

  stage = 'account settings authorization';

  denied(await graphql(UPDATE_PROFILE, {
    input: { name: 'Unauthorized Account' },
  }));

  denied(await graphql(CHANGE_PASSWORD, {
    input: {
      currentPassword: newPassword,
      newPassword: oldPassword,
    },
  }));

  denied(await graphql(SIGN_OUT_ALL, {
    input: { password: newPassword },
  }));

  console.log('PASS: Account mutations require authentication');

  stage = 'authenticated profile update';

  const profile = success(
    await graphql(UPDATE_PROFILE, {
      input: { name: 'Updated Synthetic Account' },
    }, current.accessToken),
    'updateProfile',
  );

  assert.equal(profile.id, account.id);
  assert.equal(profile.name, 'Updated Synthetic Account');
  assert.equal(profile.email, email);

  const profileRecord = await prisma.user.findUniqueOrThrow({
    where: { id: account.id },
  });

  assert.equal(profileRecord.name, profile.name);

  console.log('PASS: Authenticated profile update');

  stage = 'profile validation';

  denied(await graphql(UPDATE_PROFILE, {
    input: { name: '<script>' },
  }, current.accessToken));

  console.log('PASS: Invalid profile input rejected');

  stage = 'password validation and error sanitization';

  const invalidPassword = 'Qz!7abc';

  const invalidResult = await graphql(CHANGE_PASSWORD, {
    input: {
      currentPassword: newPassword,
      newPassword: invalidPassword,
    },
  }, current.accessToken);

  denied(invalidResult);

  assert.ok(
    !JSON.stringify(invalidResult).includes(invalidPassword),
  );

  console.log('PASS: Password validation does not expose input values');

  stage = 'incorrect current password rejection';

  const incorrectPassword = 'SyntheticIncorrect789!';

  const incorrectResult = await graphql(CHANGE_PASSWORD, {
    input: {
      currentPassword: incorrectPassword,
      newPassword: oldPassword,
    },
  }, current.accessToken);

  denied(incorrectResult);

  assert.ok(
    !JSON.stringify(incorrectResult).includes(incorrectPassword),
  );

  const unchanged = await prisma.user.findUniqueOrThrow({
    where: { id: account.id },
  });

  assert.equal(
    unchanged.authVersion,
    profileRecord.authVersion,
  );

  assert.equal(
    unchanged.passwordHash,
    profileRecord.passwordHash,
  );

  console.log('PASS: Incorrect current password rejected');

  stage = 'authenticated password change';

  const changedPassword = 'SyntheticChanged789!';

  assert.equal(success(
    await graphql(CHANGE_PASSWORD, {
      input: {
        currentPassword: newPassword,
        newPassword: changedPassword,
      },
    }, current.accessToken),
    'changePassword',
  ), true);

  denied(await graphql(ME, {}, current.accessToken));

  denied(await graphql(REFRESH, {
    input: { refreshToken: current.refreshToken },
  }));

  assert.equal(await prisma.refreshToken.count({
    where: { userId: account.id },
  }), 0);

  console.log('PASS: Password change revokes existing sessions');

  stage = 'authentication after password change';

  const changedSession = success(
    await graphql(LOGIN, {
      input: {
        email,
        password: changedPassword,
      },
    }),
    'login',
  );

  assert.equal(changedSession.user.id, account.id);

  console.log('PASS: Changed password login successful');

  stage = 'sign out all devices authorization';

  denied(await graphql(SIGN_OUT_ALL, {
    input: { password: incorrectPassword },
  }, changedSession.accessToken));

  stage = 'sign out all devices';

  assert.equal(success(
    await graphql(SIGN_OUT_ALL, {
      input: { password: changedPassword },
    }, changedSession.accessToken),
    'signOutAllDevices',
  ), true);

  denied(await graphql(ME, {}, changedSession.accessToken));

  denied(await graphql(REFRESH, {
    input: { refreshToken: changedSession.refreshToken },
  }));

  assert.equal(await prisma.refreshToken.count({
    where: { userId: account.id },
  }), 0);

  console.log('PASS: All existing sessions revoked');

  stage = 'authentication after global sign out';

  const finalSession = success(
    await graphql(LOGIN, {
      input: {
        email,
        password: changedPassword,
      },
    }),
    'login',
  );

  assert.equal(finalSession.user.id, account.id);

  console.log('PASS: Global sign out preserves valid credentials');
  console.log('PASS: ACCOUNT SETTINGS END-TO-END RUNTIME');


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
