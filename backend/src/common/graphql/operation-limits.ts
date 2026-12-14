import type { ApolloServerPlugin, BaseContext } from '@apollo/server';
import { GraphQLError, Kind } from 'graphql';
import type { DocumentNode, FragmentDefinitionNode, OperationDefinitionNode, SelectionNode } from 'graphql';

// Count expanded selections conservatively, including skipped and repeated
// fragments. Do not trust directives or variables to reduce the cost.
export const GRAPHQL_OPERATION_LIMITS = Object.freeze({
  tokens: 6000,
  depth: 12,
  fields: 200,
  aliases: 40,
  selections: 400,
  queryRootFields: 10,
  mutationRootFields: 1,
});

function rejectOperation(): never {
  throw new GraphQLError('GraphQL operation exceeds supported limits', {
    extensions: { code: 'GRAPHQL_VALIDATION_FAILED', http: { status: 400 } },
  });
}

export function enforceOperationLimits(document: DocumentNode, operation: OperationDefinitionNode): void {
  const limits = GRAPHQL_OPERATION_LIMITS;
  const fragments = new Map<string, FragmentDefinitionNode>();
  for (const definition of document.definitions) {
    if (definition.kind === Kind.FRAGMENT_DEFINITION) fragments.set(definition.name.value, definition);
  }
  const pending: Array<{ selection: SelectionNode; depth: number }> = [];
  let scheduled = 0;
  function enqueue(selections: readonly SelectionNode[], depth: number): void {
    scheduled += selections.length;
    if (scheduled > limits.selections) rejectOperation();
    for (const selection of selections) pending.push({ selection, depth });
  }
  let fields = 0;
  let aliases = 0;
  let rootFields = 0;
  const rootLimit = operation.operation === 'mutation' ? limits.mutationRootFields : limits.queryRootFields;
  enqueue(operation.selectionSet.selections, 1);
  while (pending.length > 0) {
    const { selection, depth } = pending.pop()!;
    if (selection.kind === Kind.FIELD) {
      fields += 1;
      if (selection.alias) aliases += 1;
      if (depth === 1) rootFields += 1;
      if (depth > limits.depth || fields > limits.fields || aliases > limits.aliases || rootFields > rootLimit) {
        rejectOperation();
      }
      if (selection.selectionSet) enqueue(selection.selectionSet.selections, depth + 1);
    } else if (selection.kind === Kind.INLINE_FRAGMENT) {
      enqueue(selection.selectionSet.selections, depth);
    } else {
      const fragment = fragments.get(selection.name.value);
      if (!fragment) rejectOperation();
      enqueue(fragment.selectionSet.selections, depth);
    }
  }
}

// This hook also runs on cached validated documents, before any resolver.
export function createOperationLimitsPlugin(): ApolloServerPlugin<BaseContext> {
  return {
    async requestDidStart() {
      return {
        async didResolveOperation({ document, operation }) {
          if (!operation) {
            throw new GraphQLError('Operation could not be resolved', {
              extensions: { code: 'OPERATION_RESOLUTION_FAILURE', http: { status: 400 } },
            });
          }
          enforceOperationLimits(document, operation);
        },
      };
    },
  };
}
