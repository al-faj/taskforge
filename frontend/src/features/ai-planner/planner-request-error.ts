import { CombinedGraphQLErrors } from '@apollo/client/errors'

const knownRejections: Record<string, string> = {
  'AI planner user daily limit reached':
    'Daily AI request limit reached. Your existing plan is safe.',

  'AI planner organization daily limit reached':
    'Organization daily AI request limit reached. Your existing plan is safe.',

  'AI planner global daily limit reached':
    'AI planning capacity is currently exhausted. Your existing plan is safe.',

  'Organization already has an active AI planning job':
    'Another AI planning request is active in your organization.',

  'Planning draft version changed; refresh and try again':
    'The saved plan has changed. Refresh and review the latest version.',

  'Approved planning drafts cannot be changed':
    'Approved plans cannot be refined.',
}

export function classifyPlanningError(error: unknown) {
  if (
    CombinedGraphQLErrors.is(error) &&
    error.errors.length === 1
  ) {
    const detail = error.errors[0]

    if (
      detail &&
      Object.hasOwn(knownRejections, detail.message)
    ) {
      return {
        definitiveRejection: true,
        message: knownRejections[detail.message],
      }
    }
  }

  return {
    definitiveRejection: false,
    message:
      'Could not confirm generation. Refresh job status before trying again. Your existing draft has been preserved.',
  }
}
