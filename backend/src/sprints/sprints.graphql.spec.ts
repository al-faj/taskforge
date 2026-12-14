import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { Test } from '@nestjs/testing';
import {
  GraphQLSchemaBuilderModule,
  GraphQLSchemaFactory,
} from '@nestjs/graphql';
import { SprintsResolver } from './sprints.resolver.js';

const { parse, validate } = createRequire(import.meta.url)(
  'graphql',
) as typeof import('graphql');

describe('Sprint frontend GraphQL contract', () => {
  it('validates all seven operations against the backend schema', async () => {
    const module = await Test.createTestingModule({
      imports: [GraphQLSchemaBuilderModule],
    }).compile();

    try {
      const schema = await module
        .get(GraphQLSchemaFactory)
        .create([SprintsResolver]);

      const source = readFileSync(
        new URL(
          '../../../frontend/src/pages/sprints.graphql.ts',
          import.meta.url,
        ),
        'utf8',
      );

      const operations = [...source.matchAll(/gql`([\s\S]*?)`/g)]
        .map(match => match[1]);

      expect(operations).toHaveLength(7);

      for (const operation of operations) {
        expect(
          validate(schema, parse(operation))
            .map(error => error.message),
        ).toEqual([]);
      }
    } finally {
      await module.close();
    }
  });
});
