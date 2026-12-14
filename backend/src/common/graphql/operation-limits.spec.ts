import { ApolloServer } from '@apollo/server';
import { getOperationAST, parse } from 'graphql';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createOperationLimitsPlugin, enforceOperationLimits, GRAPHQL_OPERATION_LIMITS } from './operation-limits.js';
import { formatGraphQLError } from './format-error.js';

function check(source: string, name?: string): void {
  const document = parse(source);
  const operation = getOperationAST(document, name);
  if (!operation) throw new Error('Missing test operation');
  enforceOperationLimits(document, operation);
}

function nested(depth: number): string {
  return '{ root { ' + 'child { '.repeat(depth - 2) + 'value' + ' }'.repeat(depth - 2) + ' } }';
}

describe('GraphQL operation limits', () => {
  it('accepts ordinary queries and a single mutation', () => {
    expect(() => check('query { root { value child { value } } }')).not.toThrow();
    expect(() => check('mutation { change }')).not.toThrow();
  });
  it('enforces the depth boundary', () => {
    expect(() => check(nested(12))).not.toThrow();
    expect(() => check(nested(13))).toThrow('exceeds supported limits');
  });
  it('counts all root fields even through fragments', () => {
    const fields = Array.from({ length: 11 }, (_, i) => `a${i}: ping`).join(' ');
    expect(() => check(`query { ...Roots } fragment Roots on Query { ${fields} }`)).toThrow();
  });
  it('rejects multiple mutation roots, including inline fragments', () => {
    expect(() => check('mutation { change ... on Mutation { second: change } }')).toThrow();
  });
  it('rejects excessive aliases below the root', () => {
    expect(() => check(`{ root { ${Array.from({length: 41}, (_, i) => `v${i}: value`).join(' ')} } }`)).toThrow();
  });
  it('counts fields even when aliases are absent', () => {
    expect(() => check(`{ root { ${'value '.repeat(200)} } }`)).toThrow();
  });
  it('bounds repeated fragment expansion even without distinct fields', () => {
    const fragments = Array.from({length: 10}, (_, i) => `fragment F${i} on Node { ...F${i+1} ...F${i+1} }`).join('\n');
    expect(() => check(`{ root { ...F0 } } ${fragments} fragment F10 on Node { value }`)).toThrow();
  });
  it('does not rely on client directives to reduce work', () => {
    expect(() => check('mutation { change second: change @skip(if: true) }')).toThrow();
  });
  it('terminates even if called directly with a cyclic fragment', () => {
    expect(() => check('{ root { ...Loop } } fragment Loop on Node { ...Loop }')).toThrow();
  });
  it('checks the selected operation in a multi-operation document', () => {
    const query = 'query Small { ping } mutation Large { change second: change }';
    expect(() => check(query, 'Small')).not.toThrow();
    expect(() => check(query, 'Large')).toThrow();
  });
});

describe('Apollo operation protection', () => {
  let server: ApolloServer | undefined;
  afterEach(async () => { await server?.stop(); server = undefined; });
  function setup() {
    const ping = vi.fn(() => 'pong');
    const change = vi.fn(() => 'ok');
    server = new ApolloServer({
      typeDefs: 'type Query { ping: String } type Mutation { change: String }',
      resolvers: { Query: { ping }, Mutation: { change } },
      parseOptions: { maxTokens: GRAPHQL_OPERATION_LIMITS.tokens },
      allowBatchedHttpRequests: false,
      plugins: [createOperationLimitsPlugin()],
      formatError: (formatted, error) => formatGraphQLError(formatted, error, true),
    });
    return { server, ping, change };
  }
  it('executes an ordinary operation', async () => {
    const { server, ping } = setup();
    const result = await server.executeOperation({ query: '{ ping }' });
    expect(result.body.kind).toBe('single');
    if (result.body.kind !== 'single') throw new Error('Unexpected response');
    expect(result.body.singleResult.data?.ping).toBe('pong');
    expect(ping).toHaveBeenCalledTimes(1);
  });
  it('rejects an ambiguous operation without running any resolver', async () => {
    const { server, ping } = setup();
    const result = await server.executeOperation({ query: 'query First { ping } query Second { ping }' });
    if (result.body.kind !== 'single') throw new Error('Unexpected response');
    expect(result.body.singleResult.errors?.[0]?.extensions?.code).toBe('OPERATION_RESOLUTION_FAILURE');
    expect(result.body.singleResult.data).toBeUndefined();
    expect(ping).not.toHaveBeenCalled();
  });
  it('rejects an unknown operation name without running any resolver', async () => {
    const { server, ping } = setup();
    const result = await server.executeOperation({ query: 'query First { ping }', operationName: 'Missing' });
    if (result.body.kind !== 'single') throw new Error('Unexpected response');
    expect(result.body.singleResult.errors?.[0]?.extensions?.code).toBe('OPERATION_RESOLUTION_FAILURE');
    expect(result.body.singleResult.data).toBeUndefined();
    expect(ping).not.toHaveBeenCalled();
  });
  it('rejects an oversized root query before any resolver including on cache hits', async () => {
    const { server, ping } = setup();
    const query = `{ ${Array.from({length: 11}, (_, i) => `a${i}: ping`).join(' ')} }`;
    for (let i = 0; i < 2; i += 1) {
      const result = await server.executeOperation({ query });
      if (result.body.kind !== 'single') throw new Error('Unexpected response');
      expect(result.body.singleResult.errors?.[0]?.extensions?.code).toBe('GRAPHQL_VALIDATION_FAILED');
      expect(result.body.singleResult.data).toBeUndefined();
      expect(result.http.status).toBe(400);
    }
    expect(ping).not.toHaveBeenCalled();
  });
  it('rejects multiple mutations without partial side effects', async () => {
    const { server, change } = setup();
    const result = await server.executeOperation({ query: 'mutation { change second: change }' });
    if (result.body.kind !== 'single') throw new Error('Unexpected response');
    expect(result.body.singleResult.errors?.[0]?.extensions?.code).toBe('GRAPHQL_VALIDATION_FAILED');
    expect(change).not.toHaveBeenCalled();
  });
  it('rejects excessive parser tokens before execution', async () => {
    const { server, ping } = setup();
    const result = await server.executeOperation({ query: `{ ${'ping '.repeat(6001)} }` });
    if (result.body.kind !== 'single') throw new Error('Unexpected response');
    expect(result.body.singleResult.errors?.[0]?.extensions?.code).toBe('GRAPHQL_PARSE_FAILED');
    expect(ping).not.toHaveBeenCalled();
  });
});
