import { Field, ID, ObjectType } from '@nestjs/graphql';

@ObjectType()
export class GlobalSearchHit {
  @Field(() => ID)
  id!: string;

  @Field()
  label!: string;

  @Field(() => ID, { nullable: true })
  projectId?: string | null;
}

@ObjectType()
export class GlobalSearchPage {
  @Field(() => [GlobalSearchHit])
  items!: GlobalSearchHit[];

  @Field()
  hasMore!: boolean;
}

@ObjectType()
export class GlobalSearchResult {
  @Field(() => ID)
  organizationId!: string;

  @Field(() => GlobalSearchPage)
  projects!: GlobalSearchPage;

  @Field(() => GlobalSearchPage)
  tasks!: GlobalSearchPage;

  @Field(() => GlobalSearchPage)
  members!: GlobalSearchPage;
}
