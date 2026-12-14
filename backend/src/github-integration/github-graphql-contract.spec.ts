import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import {
  GraphQLSchemaBuilderModule,
  GraphQLSchemaFactory,
} from '@nestjs/graphql';
import { Test } from '@nestjs/testing';
import { describe, expect, it } from 'vitest';
import { GitHubAnalyticsResolver } from './github-analytics.resolver.js';
import { GitHubIntegrationResolver } from './github-integration.resolver.js';

const { parse, validate } = createRequire(import.meta.url)(
  'graphql',
) as typeof import('graphql');

describe('GitHub GraphQL contract', () => {
  it('validates all frontend operations against the code-first schema', async () => {
    const module = await Test.createTestingModule({
      imports: [GraphQLSchemaBuilderModule],
    }).compile();

    try {
      const schema = await module
        .get(GraphQLSchemaFactory)
        .create([GitHubIntegrationResolver, GitHubAnalyticsResolver]);

      const sources = [
        '../../../frontend/src/features/github/github-connections.graphql.ts',
        '../../../frontend/src/features/github/github.graphql.ts',
      ].map((path) => readFileSync(new URL(path, import.meta.url), 'utf8'));

      const operations = sources.flatMap((source) =>
        [...source.matchAll(/\bgql\s*`([\s\S]*?)`/g)].map((match) => match[1]!),
      );

      expect(operations).toHaveLength(9);

      for (const operation of operations) {
        expect(
          validate(schema, parse(operation)).map((error) => error.message),
        ).toEqual([]);
      }
    } finally {
      await module.close();
    }
  });
});
