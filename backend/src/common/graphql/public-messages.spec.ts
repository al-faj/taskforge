import { describe, it, expect } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PUBLIC_ERROR_MESSAGES } from './format-error.js';
import { APPROVED_FIELDS, CONSTRAINT_MESSAGES } from './safe-validation.js';

/**
 * Keeps PUBLIC_ERROR_MESSAGES honest against the real application code:
 * - every message thrown in src/ must be a deliberate allowlist entry,
 * - every allowlist entry must still be thrown somewhere,
 * - messages must be static (no template strings / variables).
 */

const SRC = fileURLToPath(new URL('../../', import.meta.url));
const SELF = 'common/graphql/format-error.ts';

const KNOWN_CLASSES = [
  'BadRequestException',
  'UnsupportedMediaTypeException',
  'UnauthorizedException',
  'ForbiddenException',
  'NotFoundException',
  'ConflictException',
  'ServiceUnavailableException',
] as const;

/** Nest's default message when an exception is created without arguments. */
const DEFAULT_MESSAGE: Record<string, string> = {
  BadRequestException: 'Bad Request',
  UnauthorizedException: 'Unauthorized',
  ForbiddenException: 'Forbidden',
  NotFoundException: 'Not Found',
  ConflictException: 'Conflict',
  ServiceUnavailableException: 'Service Unavailable',
};

function sourceFiles(): string[] {
  return (readdirSync(SRC, { recursive: true }) as string[])
    .filter((f) => f.endsWith('.ts') && !f.endsWith('.spec.ts') && f !== SELF)
    .map((f) => join(SRC, f));
}

type Thrown = {
  file: string;
  className: string;
  message: string | null;
  problem?: string;
};

// Exact reviewed HTTP-only rate-limit calls; any other direct HttpException still fails the audit.
function isAttachmentRateLimit(file: string, arg: string): boolean {
  return (file === 'project-discussions/discussion-attachment-stage.ts' && arg === "'Attachment upload limit reached', HttpStatus.TOO_MANY_REQUESTS") ||
    (file === 'project-discussions/discussion-attachment-lifecycle.ts' && arg === "'Attachment download limit reached', HttpStatus.TOO_MANY_REQUESTS");
}

function collectThrown(): Thrown[] {
  const result: Thrown[] = [];
  const classAlternation =
    '[A-Za-z]*Exception|PlannerDocumentValidationError';
  const call = new RegExp(
    `new\\s+(${classAlternation})\\s*\\(\\s*([^)]*?)\\s*\\)`,
    'gs',
  );

  for (const path of sourceFiles()) {
    const file = relative(SRC, path);
    const text = readFileSync(path, 'utf8');

    const constants = new Map<string, string>();
    for (const m of text.matchAll(
      /^const\s+([A-Z][A-Z0-9_]*)\s*=\s*(['"])((?:(?!\2).)*)\2\s*;/gm,
    )) {
      constants.set(m[1], m[3]);
    }

    for (const m of text.matchAll(call)) {
      const className = m[1];
      const arg = m[2].trim();

      if (className === 'PlannerDocumentValidationError') {
        const definition = readFileSync(
          join(SRC, 'ai-planning/planner-document.ts'),
          'utf8',
        );

        const reviewed =
          /export class PlannerDocumentValidationError extends BadRequestException\s*\{\s*constructor\(readonly reason: PlannerValidationReason\)\s*\{\s*super\('Invalid planner document'\);\s*\}\s*\}/;

        result.push({
          file,
          className,
          message: reviewed.test(definition)
            ? 'Invalid planner document'
            : null,
          problem: reviewed.test(definition)
            ? undefined
            : 'Planner validation exception definition changed',
        });
        continue;
      }

      if (className === 'ThrottlerException') {
        const reviewed =
          file === 'common/guards/gql-throttler.guard.ts' &&
          arg === '' &&
          /import\s*\{[^}]*\bThrottlerException\b[^}]*\}\s*from\s*'@nestjs\/throttler'/.test(text);

        result.push({
          file,
          className,
          message: null,
          problem: reviewed
            ? undefined
            : 'Unreviewed throttling exception usage',
        });
        continue;
      }

      if (className === 'HttpException' && isAttachmentRateLimit(file, arg)) continue;

      if (!(KNOWN_CLASSES as readonly string[]).includes(className)) {
        result.push({
          file,
          className,
          message: null,
          problem: `unexpected exception class ${className}`,
        });
        continue;
      }

      if (
        className === 'ServiceUnavailableException' &&
        arg === 'result'
      ) {
        // Readiness response payload, not a client-facing exception message.
        continue;
      }

      if (arg === '') {
        result.push({ file, className, message: DEFAULT_MESSAGE[className] });
        continue;
      }

      const literal = /^(['"])((?:(?!\1).)*)\1,?$/s.exec(arg);
      if (literal) {
        result.push({ file, className, message: literal[2] });
        continue;
      }

      const constant = /^([A-Z][A-Z0-9_]*)$/.exec(arg);
      if (constant && constants.has(constant[1])) {
        result.push({ file, className, message: constants.get(constant[1])! });
        continue;
      }

      result.push({
        file,
        className,
        message: null,
        problem: `non-static message: ${arg.slice(0, 60)}`,
      });
    }

    const directHttp = [...text.matchAll(/new\s+HttpException\s*\(\s*([^)]*?)\s*\)/gs)];
    if (directHttp.some(match => !isAttachmentRateLimit(file, match[1].trim()))) {
      result.push({
        file,
        className: 'HttpException',
        message: null,
        problem: 'direct HttpException is not covered by the status policy',
      });
    }
  }

  return result;
}


const HTTP_WEBHOOK_FILE =
  'github-integration/github-webhook.controller.ts';

const HTTP_ONLY_WEBHOOK_MESSAGES = new Set([
  'GitHub webhook requires JSON',
  'Invalid GitHub webhook signature',
  'Invalid GitHub webhook headers',
  'GitHub webhook temporarily unavailable',
  'Not Found',
  'Invalid GitHub webhook',
  'GitHub webhook delivery conflict',
]);

// These reviewed operational or internal failures must remain masked in
// production. They are intentionally not part of PUBLIC_ERROR_MESSAGES.
const MASKED_FAILURES: readonly Thrown[] = [
  { file: 'project-discussions/discussion-attachment-stage.ts', className: 'BadRequestException', message: 'Invalid attachment scope' },
  { file: 'project-discussions/discussion-attachment-stage.ts', className: 'BadRequestException', message: 'Invalid attachment' },
  { file: 'project-discussions/discussion-attachment-stage.ts', className: 'BadRequestException', message: 'Unsupported attachment content' },
  { file: 'project-discussions/discussion-attachment-stage.ts', className: 'ForbiddenException', message: 'Attachment access denied' },
  { file: 'project-discussions/discussion-attachment-stage.ts', className: 'ServiceUnavailableException', message: 'Attachment temporarily unavailable' },
  { file: 'project-discussions/discussion-attachment-lifecycle.ts', className: 'ServiceUnavailableException', message: 'Attachment temporarily unavailable' },
  { file: 'project-discussions/discussion-attachment-lifecycle.ts', className: 'NotFoundException', message: 'Attachment not found' },
  { file: 'project-discussions/discussion-attachment-http.runtime.ts', className: 'NotFoundException', message: 'Attachment not found' },
  { file: 'project-discussions/discussion-attachment-metadata.ts', className: 'NotFoundException', message: 'Attachment not found' },
  { file: 'project-discussions/discussion-attachment.controller.ts', className: 'BadRequestException', message: 'Invalid attachment' },
  {
    file: 'ai-assistant/ai-assistant-query.ts',
    className: 'ServiceUnavailableException',
    message: 'AI assistant temporarily unavailable',
  },
  {
    file: 'ai-assistant/ai-assistant.service.ts',
    className: 'ServiceUnavailableException',
    message: 'AI assistant unavailable',
  },
  {
    file: 'ai-assistant/forge-conversation.service.ts',
    className: 'ServiceUnavailableException',
    message: 'AI assistant unavailable',
  },
  {
    file: 'ai-assistant/forge-conversation.service.ts',
    className: 'ServiceUnavailableException',
    message: 'AI assistant temporarily unavailable',
  },
  {
    file: 'notifications/notifications.service.ts',
    className: 'BadRequestException',
    message: 'Invalid discussion notification type',
  },
];

function maskedFailureKey(t: Thrown): string {
  return `${t.file}\0${t.className}\0${t.message ?? ''}`;
}

const MASKED_FAILURE_KEYS = new Set(MASKED_FAILURES.map(maskedFailureKey));

function isReviewedMaskedFailure(t: Thrown): boolean {
  return MASKED_FAILURE_KEYS.has(maskedFailureKey(t));
}

describe('public error messages vs. actual application code', () => {
  const thrown = collectThrown();

  it('finds the application exceptions (guards against a broken scanner)', () => {
    expect(thrown.length).toBeGreaterThan(20);
  });

  it('every thrown exception uses a known class and a static message', () => {
    expect(
      thrown.filter((t) => t.problem).map((t) => `${t.file}: ${t.problem}`),
    ).toEqual([]);
  });

  it('every thrown message is in PUBLIC_ERROR_MESSAGES', () => {
    const missing = thrown
      .filter(
        (t) => t.message !== null && !(PUBLIC_ERROR_MESSAGES.has(t.message) || (t.file === HTTP_WEBHOOK_FILE && HTTP_ONLY_WEBHOOK_MESSAGES.has(t.message)) || isReviewedMaskedFailure(t)),
      )
      .map((t) => `${t.file}: "${t.message}"`);

    expect(missing).toEqual([]);
  });

  it('keeps reviewed operational and internal failures masked', () => {
    const actual = new Set(
      thrown.filter(isReviewedMaskedFailure).map(maskedFailureKey),
    );

    expect(actual).toEqual(MASKED_FAILURE_KEYS);

    for (const failure of MASKED_FAILURES) {
      expect(PUBLIC_ERROR_MESSAGES.has(failure.message!)).toBe(false);
    }
  });

  it('keeps webhook HTTP messages separate from GraphQL', () => {
    const actual = new Set(
      thrown
        .filter((t) => t.file === HTTP_WEBHOOK_FILE)
        .map((t) => t.message),
    );

    expect(actual).toEqual(HTTP_ONLY_WEBHOOK_MESSAGES);

    for (const message of HTTP_ONLY_WEBHOOK_MESSAGES) {
      expect(PUBLIC_ERROR_MESSAGES.has(message)).toBe(false);
    }
  });

  it('every PUBLIC_ERROR_MESSAGES entry is still thrown somewhere', () => {
    const used = new Set(thrown.map((t) => t.message));
    const unused = [...PUBLIC_ERROR_MESSAGES].filter((m) => !used.has(m));

    expect(unused).toEqual([]);
  });
});

/**
 * Keeps the validation feedback allowlists (safe-validation.ts) honest against
 * the real DTOs. Production feedback is generated only for APPROVED_FIELDS and
 * CONSTRAINT_MESSAGES, so a DTO that adds a field or uses another rule would
 * silently degrade to the generic fallback; this fails first so the addition
 * is reviewed on purpose.
 */
describe('DTO fields and rules vs. the validation feedback allowlists', () => {
  function inputTypeClassBodies(source: string): string[] {
    const bodies: string[] = [];
    const marker = /@InputType\s*\([^)]*\)\s*(?:export\s+)?class\s+\w+[^{]*{/g;

    for (const match of source.matchAll(marker)) {
      const open = (match.index ?? 0) + match[0].lastIndexOf('{');
      let depth = 0;
      for (let index = open; index < source.length; index += 1) {
        if (source[index] === '{') depth += 1;
        if (source[index] === '}') depth -= 1;
        if (depth === 0) {
          bodies.push(source.slice(open + 1, index));
          break;
        }
      }
    }
    return bodies;
  }

  /** decorator used in DTOs -> constraint name class-validator reports */
  const DECORATOR_TO_CONSTRAINT: Record<string, string | null> = {
    IsNotEmpty: 'isNotEmpty',
    IsString: 'isString',
    IsEmail: 'isEmail',
    IsDate: 'isDate',
    IsUUID: 'isUuid',
    MaxLength: 'maxLength',
    MinLength: 'minLength',
    Length: 'isLength',
    Matches: 'matches',
    IsEnum: 'isEnum',
    IsInt: 'isInt',
    IsBoolean: 'isBoolean',
    IsArray: 'isArray',
    ArrayMaxSize: 'arrayMaxSize',
    ArrayNotEmpty: 'arrayNotEmpty',
    IsNotBlank: 'isNotBlank',
    HasNoControlCharacters: 'hasNoControlCharacters',
    IsUtf8ByteLength: 'isUtf8ByteLength',
    Min: 'min',
    Max: 'max',
    IsOptional: null, // reports no constraint
  };

  const texts = sourceFiles().map((path) => ({
    file: relative(SRC, path),
    text: readFileSync(path, 'utf8'),
  }));

  const dtoTexts = texts.filter(({ text }) =>
    /@InputType\(/.test(text) && /from 'class-validator'/.test(text),
  );
  const inputClasses = dtoTexts.flatMap(({ file, text }) =>
    inputTypeClassBodies(text).map(body => ({ file, text: body })),
  );

  it('finds the DTO files (guards against a broken scanner)', () => {
    expect(dtoTexts.length).toBeGreaterThanOrEqual(8);
  });

  it('every class-validator decorator in src/ maps to an approved constraint', () => {
    const decorator =
      /@((?:Is|Has|Min|Max|Length|Matches|Array|Validat|Contains|NotContains|Equals|NotEquals|Allow|Ignore|Custom)\w*)\s*\(/g;

    const unknown = inputClasses.flatMap(({ file, text }) =>
      [...text.matchAll(decorator)]
        .map((m) => m[1])
        .filter((name) => !(name in DECORATOR_TO_CONSTRAINT))
        .map((name) => `${file}: @${name}`),
    );

    expect(unknown).toEqual([]);
  });

  it('custom validators are registered only in the reviewed validation module', () => {
    const offenders = texts
      .filter(({ text }) =>
        /registerDecorator|ValidatorConstraint|ValidateBy\b/.test(text),
      )
      .map(({ file }) => file);

    expect(offenders).toEqual(['common/validation/input-validation.ts']);
  });

  it('every approved constraint is used by some DTO, and every used one is approved', () => {
    const used = new Set<string>();

    for (const { text } of inputClasses) {
      for (const m of text.matchAll(
        /@(Is\w+|Has\w+|Min\w*|Max\w*|Array\w*|Length|Matches)\s*\(/g,
      )) {
        const constraint = DECORATOR_TO_CONSTRAINT[m[1]];
        if (constraint) used.add(constraint);
      }
    }

    expect([...used].sort()).toEqual([...CONSTRAINT_MESSAGES.keys()].sort());
  });

  it('APPROVED_FIELDS is exactly the set of DTO properties', () => {
    const props = new Set<string>();

    for (const { text } of inputClasses) {
      // Include both multiline and inline decorator/property declarations.
      for (const m of text.matchAll(/\b([a-z_]\w*)[!?]\s*:\s*[^;]+;/g)) {
        props.add(m[1]);
      }
    }

    expect([...props].sort()).toEqual([...APPROVED_FIELDS].sort());
  });
});
