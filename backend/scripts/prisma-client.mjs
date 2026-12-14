import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { execFileSync } from 'node:child_process';

const require = createRequire(import.meta.url);

const packageDir = path.dirname(
  require.resolve('@prisma/client/package.json')
);

const generated = path.join(packageDir, '.prisma/client');

const runtime = path.resolve(
  packageDir, '../../.prisma/client'
);

const mode = process.argv[2] ?? 'generate';

if (!['generate', 'sync'].includes(mode)) {
  throw new Error('Invalid Prisma client operation');
}

if (mode === 'generate') {
  const dummyUrl =
    'postgresql://unused:unused@127.0.0.1:1/unused';

  execFileSync('pnpm', ['exec', 'prisma', 'generate'], {
    stdio: 'inherit',
    env: {
      ...process.env,
      DATABASE_URL: dummyUrl,
      DATABASE_URL_UNPOOLED: dummyUrl,
    },
  });
}

if (!fs.existsSync(path.join(generated, 'index.js'))) {
  throw new Error('Generated Prisma client missing');
}

fs.mkdirSync(path.dirname(runtime), { recursive: true });

const sameLocation =
  fs.existsSync(runtime) &&
  fs.realpathSync(runtime) === fs.realpathSync(generated);

if (!sameLocation) {
  fs.cpSync(generated, runtime, {
    recursive: true,
    force: true,
  });
}

const expected = require(path.join(generated, 'index.js'));
const actual = require('@prisma/client');

if (typeof actual.PrismaClient !== 'function') {
  throw new Error('Prisma runtime client unavailable');
}

for (const key of [
  'AiPlanningJobStatus',
  'AiPlanningDraftStatus',
  'AiQuotaReservationStatus',
  'GitHubInstallationStatus',
  'GitHubRepositoryStatus',
  'GitHubAccountType',
  'GitHubRepositorySelection',
]) {
  if (!actual[key] ||
      JSON.stringify(actual[key]) !== JSON.stringify(expected[key])) {
    throw new Error(`Prisma runtime enum mismatch: ${key}`);
  }
}

if (
  JSON.stringify(actual.Prisma.dmmf.datamodel) !==
  JSON.stringify(expected.Prisma.dmmf.datamodel)
) {
  throw new Error('Prisma runtime data model mismatch');
}

console.log('PASS: Generated and runtime Prisma clients match.');
