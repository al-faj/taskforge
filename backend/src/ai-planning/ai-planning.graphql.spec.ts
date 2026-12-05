import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { parse, validate } = require('graphql') as typeof import('graphql');
import { Test } from '@nestjs/testing';
import {
  GraphQLSchemaBuilderModule,
  GraphQLSchemaFactory,
} from '@nestjs/graphql';
import { AiPlanningResolver } from './ai-planning.resolver.js';

describe('AI planning GraphQL schema', () => {
  it('builds the schema with nullable scalar metadata', async () => {
    const module = await Test.createTestingModule({
      imports: [GraphQLSchemaBuilderModule],
    }).compile();

    try {
      const schema = await module
        .get(GraphQLSchemaFactory)
        .create([AiPlanningResolver]);

      const queries = schema.getQueryType()?.getFields();
      const mutations = schema.getMutationType()?.getFields();

      for (const name of [
        'aiPlanningDraft',
        'aiPlanningDrafts',
        'aiPlanningJob',
        'aiPlanningJobs',
        'aiPlanningUsage',
      ]) {
        expect(queries?.[name]).toBeDefined();
      }

      for (const name of [
        'createAiPlanningDraft',
        'updateAiPlanningDraft',
        'approveAiPlanningDraft',
        'requestAiPlanningJob',
        'cancelAiPlanningJob',
      ]) {
        expect(mutations?.[name]).toBeDefined();
      }

      expect(schema.getType('AiPlanningDraftView')).toBeDefined();
      expect(schema.getType('AiPlanningJobView')).toBeDefined();

      const source = readFileSync(
        new URL(
          '../../../frontend/src/features/ai-planner/ai-planner.graphql.ts',
          import.meta.url,
        ),
        'utf8',
      );

      const documents = new Map<string, string>();

      for (const match of source.matchAll(
        /export const ([A-Z_]+) = gql`([^`]*)`/g,
      )) {
        documents.set(match[1]!, match[2]!);
      }

      expect(documents.size).toBe(12);

      let operationCount = 0;

      for (const [name, template] of documents) {
        if (name.endsWith('_FIELDS')) continue;

        const expanded = template.replace(
          /[$][{]([A-Z_]+)[}]/g,
          (_match, fragment: string) => {
            const value = documents.get(fragment);
            if (!value) throw new Error('Missing GraphQL fragment');
            return value;
          },
        );

        const errors = validate(schema, parse(expanded));

        expect(
          errors.map((error) => error.message),
          name,
        ).toEqual([]);

        operationCount++;
      }

      expect(operationCount).toBe(10);
    } finally {
      await module.close();
    }
  });
});
