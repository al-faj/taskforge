import { gql } from '@apollo/client'
import { MockedProvider } from '@apollo/client/testing/react'
import { fireEvent, render, screen } from '@testing-library/react'
import { useState } from 'react'
import { describe, expect, it } from 'vitest'
import { GeneralMentionPicker } from './GeneralMentions'
import { useGeneralMentions } from './use-general-mentions'

const CANDIDATES = gql`
  query ProjectGeneralMentionCandidates($organizationId: ID!, $projectId: ID!) {
    projectGeneralMentionCandidates(organizationId: $organizationId, projectId: $projectId) { id name }
  }
`

const ORGANIZATION = '10000000-0000-4000-8000-000000000001'
const FIRST_PROJECT = '10000000-0000-4000-8000-000000000002'
const SECOND_PROJECT = '10000000-0000-4000-8000-000000000003'
const ALICE = '10000000-0000-4000-8000-000000000004'

function Harness({ projectId }: { projectId: string }) {
  const [draft, setDraft] = useState('')
  const {
    inputRef,
    change,
    options,
    active,
    loading,
    pick,
    mentionedUserIds,
  } = useGeneralMentions({
    organizationId: ORGANIZATION,
    projectId,
    draft,
    setDraft,
  })
  return <>
    <textarea
      aria-label="Message"
      ref={inputRef}
      value={draft}
      onChange={event => change(
        event.target.value,
        event.target.selectionStart,
      )}
    />
    <GeneralMentionPicker
      options={options}
      active={active}
      loading={loading}
      onPick={pick}
    />
    <output data-testid="mention-ids">{mentionedUserIds.join(',')}</output>
  </>
}

const mocks = [FIRST_PROJECT, SECOND_PROJECT].map(projectId => ({
  request: {
    query: CANDIDATES,
    variables: { organizationId: ORGANIZATION, projectId },
  },
  result: {
    data: {
      projectGeneralMentionCandidates: projectId === FIRST_PROJECT
        ? [{ id: ALICE, name: 'Alice' }]
        : [],
    },
  },
}))

describe('general mention lifecycle', () => {
  it('keeps keyboard selection behavior and drops retained IDs when project scope changes', async () => {
    const view = render(<MockedProvider mocks={mocks}>
      <Harness projectId={FIRST_PROJECT} />
    </MockedProvider>)
    const editor = screen.getByRole('textbox', { name: 'Message' })
    fireEvent.change(editor, {
      target: { value: 'Hi @Al', selectionStart: 6 },
    })
    fireEvent.click(await screen.findByRole('option', { name: /Alice/ }))
    expect(screen.getByTestId('mention-ids')).toHaveTextContent(ALICE)

    view.rerender(<MockedProvider mocks={mocks}>
      <Harness projectId={SECOND_PROJECT} />
    </MockedProvider>)
    expect(screen.getByTestId('mention-ids')).toBeEmptyDOMElement()
  })
})
