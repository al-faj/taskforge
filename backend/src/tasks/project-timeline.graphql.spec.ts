import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { Test } from '@nestjs/testing';
import {
  GraphQLSchemaBuilderModule,
  GraphQLSchemaFactory,
} from '@nestjs/graphql';
import './entities/task.entity.js';
import { TasksResolver } from './tasks.resolver.js';
import { ProjectTimelineResolver } from './project-timeline.resolver.js';

const { parse, validate } = createRequire(import.meta.url)(
  'graphql',
) as typeof import('graphql');

describe('Project timeline GraphQL contract', () => {
  it('validates all frontend timeline operations against the backend schema', async () => {
    const module = await Test.createTestingModule({
      imports: [GraphQLSchemaBuilderModule],
    }).compile();

    try {
      const schema = await module.get(GraphQLSchemaFactory).create([
        TasksResolver,
        ProjectTimelineResolver,
      ]);

      const source = readFileSync(
        new URL(
          '../../../frontend/src/pages/project-timeline.graphql.ts',
          import.meta.url,
        ),
        'utf8',
      );

      const operations = [...source.matchAll(/gql`([\s\S]*?)`/g)]
        .map(match => match[1]);

      expect(operations).toHaveLength(3);

      for (const operation of operations) {
        expect(
          validate(schema, parse(operation))
            .map(error => error.message),
        ).toEqual([]);
      }

      expect(
        schema.getQueryType()?.getFields().projectTimeline,
      ).toBeDefined();

      expect(
        schema.getMutationType()?.getFields().updateTask,
      ).toBeDefined();

      expect(
        schema.getMutationType()?.getFields().updateSubtask,
      ).toBeDefined();
    } finally {
      await module.close();
    }
  });
});
