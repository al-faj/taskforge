import { describe, expect, it } from 'vitest';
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
    } finally {
      await module.close();
    }
  });
});
