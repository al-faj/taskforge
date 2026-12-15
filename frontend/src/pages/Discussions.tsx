import { gql } from '@apollo/client'
import { useQuery } from '@apollo/client/react'
import { useEffect, useMemo, useRef, useState } from 'react'
import type { CSSProperties, KeyboardEvent as ReactKeyboardEvent, PointerEvent as ReactPointerEvent } from 'react'
import ForgeAiPanel from '../features/discussions/ForgeAiPanel'
import ProjectGeneral, { type GeneralMessage } from '../features/discussions/ProjectGeneral'
import ProjectGeneralThreadPanel from '../features/discussions/ProjectGeneralThreadPanel'
import ProjectHubPanel from '../features/discussions/ProjectHubPanel'
import ProjectAnnouncements from '../features/discussions/ProjectAnnouncements'
import { useSearchParams } from 'react-router-dom'
import { useAuth } from '../auth/useAuth'
import { useAvatarDirectory } from '../components/avatar-directory'
import {
  MY_ORGANIZATIONS,
  ORGANIZATION_MEMBERS,
  ORGANIZATION_PROJECTS,
  SEARCH_PROJECT_TASKS,
} from './tasks.graphql'
import { TaskCommentsPanel } from './Tasks'
import type { Task } from './Tasks'
import './Discussions.css'
import './DiscussionsRefined.css'
import './DiscussionsSplitHub.css'
import './DiscussionsDockedEdge.css'
import './DiscussionsUnified.css'
import './DiscussionsSeamlessSidebar.css'
import '../features/discussions/DiscussionsPolishOne.css'
import './DiscussionsFinalPolish.css'
import './DiscussionsPhone.css'

type Organization = { id: string; name: string }
type Project = { id: string; organizationId: string; name: string; status: string }
type Member = { role: 'ADMIN' | 'MANAGER' | 'EMPLOYEE'; user: { id: string } }
type TaskPage = { tasks: Task[]; hasNextPage: boolean; totalCount: number }

const DIRECT_TASK = gql`
  query DiscussionTask($organizationId: ID!, $taskId: ID!) {
    task(organizationId: $organizationId, taskId: $taskId) {
      id organizationId projectId parentId title description
      status priority createdById assigneeId dueDate createdAt updatedAt
    }
  }
`

const PAGE_SIZE = 20
const PHONE_VIEWPORT = '(max-width: 480px)'

function isPhoneViewport() {
  return window.matchMedia?.(PHONE_VIEWPORT).matches ?? false
}

export default function Discussions() {
  const [params] = useSearchParams()
  const navigationKey = [
    params.get('organizationId'),
    params.get('projectId'),
    params.get('taskId'),
    params.get('channel'),
    params.get('view'),
    params.get('announcementId'),
    params.get('messageId'),
    params.get('parentMessageId'),
  ].join(':')
  return <DiscussionsWorkspace key={navigationKey} />
}

function DiscussionsWorkspace() {
  const { user } = useAuth()
  const [params, setParams] = useSearchParams()
  const requestedOrganization = params.get('organizationId')
  const requestedProject = params.get('projectId')
  const requestedTask = params.get('taskId')
  const requestedAnnouncement = params.get('announcementId')
  const announcementsRequested = params.get('view') === 'announcements' || Boolean(requestedAnnouncement)
  const generalSelected = params.get('channel') === 'general' || !requestedTask
  const [pageIndex, setPageIndex] = useState(0)
  const [forgeAiOpen, setForgeAiOpen] = useState(false)
  const [contextVisible, setContextVisible] = useState(true)
  const [phoneContextOpen, setPhoneContextOpen] = useState(announcementsRequested)
  const [chatPercent, setChatPercent] = useState(52)
  const [channelsCollapsed, setChannelsCollapsed] = useState(false)
  const [contextMode, setContextMode] = useState<'overview' | 'announcements' | 'thread' | 'ai'>(
    announcementsRequested ? 'announcements' : 'overview',
  )
  const [generalThread, setGeneralThread] = useState<GeneralMessage | null>(null)
  const [threadScope, setThreadScope] = useState('')
  const [replyRefreshSignal, setReplyRefreshSignal] = useState(0)
  const pageRef = useRef<HTMLDivElement>(null)
  const shellRef = useRef<HTMLDivElement>(null)
  const channelListRef = useRef<HTMLDivElement>(null)
  const phoneContextToggle = useRef<HTMLButtonElement>(null)
  const contextSwitcher = useRef<HTMLDivElement>(null)
  const focusContextTab = useRef(false)
  const resizeActive = useRef(false)

  useEffect(() => {
    const page = pageRef.current
    const media = window.matchMedia?.(PHONE_VIEWPORT)
    if (!page || !media) return
    const viewport = window.visualViewport
    const updateHeight = () => {
      if (!media.matches || (viewport && viewport.scale !== 1)) {
        page.style.removeProperty('--tf-discussions-viewport-bottom')
        page.removeAttribute('data-compact-viewport')
        return
      }
      // On-screen keyboards can shrink and pan the visual viewport without resizing the layout viewport.
      const height = viewport?.height ?? window.innerHeight
      const bottom = height + (viewport?.offsetTop ?? 0)
      page.style.setProperty('--tf-discussions-viewport-bottom', `${bottom}px`)
      page.toggleAttribute('data-compact-viewport', height <= 480)
    }
    updateHeight()
    media.addEventListener('change', updateHeight)
    window.addEventListener('resize', updateHeight)
    viewport?.addEventListener('resize', updateHeight)
    viewport?.addEventListener('scroll', updateHeight)
    return () => {
      media.removeEventListener('change', updateHeight)
      window.removeEventListener('resize', updateHeight)
      viewport?.removeEventListener('resize', updateHeight)
      viewport?.removeEventListener('scroll', updateHeight)
    }
  }, [])

  useEffect(() => {
    if (!phoneContextOpen || !focusContextTab.current) return
    focusContextTab.current = false
    contextSwitcher.current?.querySelector<HTMLButtonElement>('button[aria-pressed="true"]')?.focus({ preventScroll: true })
  }, [phoneContextOpen])

  function updateSplit(clientX: number) {
    const shell = shellRef.current
    if (!shell) return
    const bounds = shell.getBoundingClientRect()
    const channelWidth = shell.querySelector('.tf-discussions-channels')?.getBoundingClientRect().width ?? 220
    const available = bounds.width - channelWidth - 8
    if (available < 600) return
    const next = ((clientX - bounds.left - channelWidth) / available) * 100
    setChatPercent(Math.max(35, Math.min(70, Math.round(next))))
  }
  function beginResize(event: ReactPointerEvent<HTMLDivElement>) {
    if (event.button !== 0) return
    resizeActive.current = true
    event.currentTarget.setPointerCapture(event.pointerId)
    updateSplit(event.clientX)
  }
  function moveResize(event: ReactPointerEvent<HTMLDivElement>) {
    if (resizeActive.current) updateSplit(event.clientX)
  }
  function endResize(event: ReactPointerEvent<HTMLDivElement>) {
    resizeActive.current = false
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId)
    }
  }
  function resizeWithKeyboard(event: ReactKeyboardEvent<HTMLDivElement>) {
    if (event.key === 'ArrowLeft') { event.preventDefault(); setChatPercent(n => Math.max(35, n - 5)) }
    if (event.key === 'ArrowRight') { event.preventDefault(); setChatPercent(n => Math.min(70, n + 5)) }
    if (event.key === 'Home') { event.preventDefault(); setChatPercent(35) }
    if (event.key === 'End') { event.preventDefault(); setChatPercent(70) }
    if (event.key === 'Enter') { event.preventDefault(); setChatPercent(52) }
  }
  const {
    data: organizationsData, loading: organizationsLoading, error: organizationsError,
  } = useQuery<{ myOrganizations: Organization[] }>(MY_ORGANIZATIONS, {
    fetchPolicy: 'cache-and-network',
  })
  const organizations = organizationsData?.myOrganizations ?? []
  const organization = requestedOrganization
    ? organizations.find(item => item.id === requestedOrganization)
    : organizations[0]
  const organizationId = organization?.id ?? ''

  const {
    data: projectsData, loading: projectsLoading, error: projectsError,
  } = useQuery<{ projects: Project[] }>(ORGANIZATION_PROJECTS, {
    variables: { organizationId, includeArchived: false },
    skip: !organizationId,
    fetchPolicy: 'cache-and-network',
  })
  const projects = useMemo(() => (projectsData?.projects ?? []).filter(project =>
    project.organizationId === organizationId && project.status !== 'ARCHIVED'
  ), [projectsData?.projects, organizationId])
  const project = requestedProject
    ? projects.find(item => item.id === requestedProject)
    : projects[0]
  const projectId = project?.id ?? ''
  const scopedGeneralThread = threadScope === `${organizationId}:${projectId}` ? generalThread : null

  const { data: membersData } = useQuery<{ organizationMembers: Member[] }>(ORGANIZATION_MEMBERS, {
    variables: { organizationId },
    skip: !organizationId,
    fetchPolicy: 'cache-and-network',
  })
  const role = membersData?.organizationMembers.find(m => m.user.id === user?.id)?.role
  const avatarDirectory = useAvatarDirectory(organizationId, user?.id)

  const { data: tasksData, loading: tasksLoading, error: tasksError } = useQuery<{
    searchProjectTasks: TaskPage
  }>(SEARCH_PROJECT_TASKS, {
    variables: {
      organizationId, projectId,
      filters: {
        sortBy: 'CREATED_AT', sortDirection: 'DESC',
        limit: PAGE_SIZE, offset: pageIndex * PAGE_SIZE,
      },
    },
    skip: !organizationId || !projectId,
    fetchPolicy: 'cache-and-network',
  })
  const taskPage = tasksData?.searchProjectTasks
  const tasks = useMemo(() => (taskPage?.tasks ?? []).filter(task =>
    task.organizationId === organizationId && task.projectId === projectId
  ), [taskPage?.tasks, organizationId, projectId])

  const { data: directData, error: directError, loading: directLoading } = useQuery<{
    task: Task
  }>(DIRECT_TASK, {
    variables: { organizationId, taskId: requestedTask ?? '' },
    skip: !organizationId || !projectId || !requestedTask || generalSelected,
    fetchPolicy: 'cache-and-network',
  })
  const directTask = directData?.task
  const activeTask = generalSelected ? undefined : requestedTask
    ? directTask?.organizationId === organizationId && directTask.projectId === projectId
      ? directTask : undefined
    : tasks[0]
  const activeTaskMissing = activeTask && !tasks.some(task => task.id === activeTask.id)

  useEffect(() => {
    const list = channelListRef.current
    const media = window.matchMedia?.(PHONE_VIEWPORT)
    if (!list || !media) return
    const revealSelection = () => {
      if (!media.matches) return
      const current = list.querySelector('[aria-current="page"]')
      if (!current) return
      const rail = list.getBoundingClientRect()
      const item = current.getBoundingClientRect()
      if (item.left < rail.left || item.right > rail.right) {
        list.scrollLeft += item.left - rail.left - (rail.width - item.width) / 2
      }
    }
    revealSelection()
    media.addEventListener('change', revealSelection)
    return () => media.removeEventListener('change', revealSelection)
  }, [activeTask?.id, generalSelected, projectId, tasks])

  function chooseOrganization(id: string) {
    setContextMode('overview')
    setGeneralThread(null)
    setForgeAiOpen(false)
    setPageIndex(0)
    setParams({ organizationId: id })
  }
  function chooseProject(id: string) {
    setContextMode('overview')
    setGeneralThread(null)
    setForgeAiOpen(false)
    setPageIndex(0)
    setParams({ organizationId, projectId: id })
  }
  function chooseTask(id: string) {
    setPhoneContextOpen(false)
    setForgeAiOpen(false)
    setContextMode('overview')
    setGeneralThread(null)
    setParams({ organizationId, projectId, taskId: id })
  }
  function chooseGeneral() {
    setPhoneContextOpen(false)
    setForgeAiOpen(false)
    setContextMode('overview')
    setGeneralThread(null)
    setParams({ organizationId, projectId, channel: 'general' })
  }

  return (
    <div ref={pageRef} className="tf-discussions-page" aria-label="Workspace discussions" data-phone-context-open={phoneContextOpen || undefined}>
      <header className="tf-discussions-heading">
        <div>
          <span className="tf-discussions-kicker">COLLABORATION / TASKFORGE</span>
          <h1>Discussions</h1>
          <p>Conversations, decisions and task updates — together in one workspace.</p>
        </div>
        <div className="tf-discussions-toolbar-project" aria-label="Current project">
          <span>Project</span>
          <strong title={project?.name ?? 'Select a project'}>{project?.name ?? 'Select a project'}</strong>
        </div>
        {projectId && <button ref={phoneContextToggle} type="button" className="tf-discussions-phone-context-toggle"
          aria-expanded={phoneContextOpen} aria-controls="tf-project-hub-panel"
          onClick={() => setPhoneContextOpen(open => !open)}>
          {phoneContextOpen ? 'Back to chat' : 'Project Hub'}
        </button>}
        <div className="tf-discussions-selectors">
          <div className="tf-discussions-view-controls" role="group" aria-label="Discussion layout">
            <button type="button" aria-pressed={!contextVisible} onClick={() => setContextVisible(value => !value)}>{contextVisible ? 'Focus chat' : 'Show Project Hub'}</button>
            {contextVisible && <button type="button" onClick={() => setChatPercent(52)} title="Balance chat and context panels">50 / 50</button>}
          </div>
          <label>Workspace
            <select aria-label="Discussion workspace" value={organizationId} onChange={event => chooseOrganization(event.target.value)} disabled={!organizations.length}>
              {!organizations.length && <option value="">No workspace</option>}
              {organizations.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
            </select>
          </label>
          <label>Project
            <select aria-label="Discussion project" value={projectId} onChange={event => chooseProject(event.target.value)} disabled={!projects.length}>
              {!projects.length && <option value="">No projects</option>}
              {projects.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
            </select>
          </label>
        </div>
      </header>

      {organizationsLoading && !organizationsData && <p role="status" className="tf-discussions-alert">Loading workspaces…</p>}
      {organizationsError && <p role="alert" className="tf-discussions-alert">Couldn't load your workspaces.</p>}
      {requestedOrganization && !organization && !organizationsLoading && <p role="alert" className="tf-discussions-alert">This workspace isn't available to your account. Select an accessible workspace.</p>}
      {projectsLoading && organizationId && !projectsData && <p role="status" className="tf-discussions-alert">Loading projects…</p>}
      {projectsError && <p role="alert" className="tf-discussions-alert">Couldn't load projects for this workspace.</p>}
      {requestedProject && !project && !projectsLoading && organizationId && <p role="alert" className="tf-discussions-alert">This project isn't available. Choose an accessible project.</p>}

      {projectId && <div ref={shellRef} className={`tf-discussions-shell${forgeAiOpen ? ' tf-discussions-shell--forge-ai' : ''}${contextVisible ? '' : ' tf-discussions-shell--focus-chat'}${channelsCollapsed ? ' tf-discussions-shell--channels-collapsed' : ''}`} style={{ '--tf-chat-track': `${chatPercent}fr`, '--tf-hub-track': `${100 - chatPercent}fr` } as CSSProperties}>
        <aside id="tf-discussions-channels" className="tf-discussions-channels" aria-label="Project conversations">
          <div className="tf-discussions-channels-top">
            <span>CONVERSATIONS</span>
          </div>
          <div ref={channelListRef} className="tf-discussions-task-list">
            <p className="tf-discussions-task-group">PROJECT CHANNELS</p>
            <button type="button" className={`tf-discussions-task${generalSelected ? ' is-selected' : ''}`}
              title="General discussion" aria-label="General discussion"
              aria-current={generalSelected ? 'page' : undefined} onClick={chooseGeneral}>
              <span className="tf-discussions-task-hash" aria-hidden="true">#</span>
              <span className="tf-discussions-task-copy"><strong>General</strong><small>Project-wide conversation</small></span>
            </button>
            <p className="tf-discussions-task-group">TASK THREADS <span>{taskPage?.totalCount ?? '—'}</span></p>
            {tasksLoading && !taskPage && <p role="status" className="tf-discussions-muted">Loading task threads…</p>}
            {tasksError && <p role="alert" className="tf-discussions-muted">Couldn't load task threads. Check your project access.</p>}
            {!tasksLoading && !tasksError && tasks.length === 0 && <p className="tf-discussions-muted">No tasks on this page.</p>}
            {(activeTaskMissing ? [activeTask, ...tasks] : tasks).map(task => <button
              key={task.id}
              type="button"
              aria-current={activeTask?.id === task.id ? 'page' : undefined}
              className={`tf-discussions-task${activeTask?.id === task.id ? ' is-selected' : ''}${activeTaskMissing && task.id === activeTask.id ? ' tf-discussions-phone-channel' : ''}`}
              title={task.title} aria-label={`Task discussion: ${task.title}`}
              onClick={() => chooseTask(task.id)}
            >
              <span className="tf-discussions-task-hash" aria-hidden="true">#</span>
              <span className="tf-discussions-task-copy"><strong>{task.title}</strong><small>{task.status.replaceAll('_', ' ').toLowerCase()}</small></span>
            </button>)}
          </div>
          {taskPage && (taskPage.hasNextPage || pageIndex > 0) && <div className="tf-discussions-pager">
            <button type="button" disabled={pageIndex === 0} onClick={() => setPageIndex(i => i - 1)}>Previous</button>
            <span>Page {pageIndex + 1}</span>
            <button type="button" disabled={!taskPage.hasNextPage} onClick={() => setPageIndex(i => i + 1)}>Next</button>
          </div>}
        </aside>
        <button type="button" className="tf-discussions-sidebar-edge"
          aria-label={channelsCollapsed ? 'Expand conversations sidebar' : 'Collapse conversations sidebar'}
          aria-expanded={!channelsCollapsed} aria-controls="tf-discussions-channels"
          title={channelsCollapsed ? 'Expand conversations' : 'Collapse conversations'}
          onClick={() => setChannelsCollapsed(value => !value)}
        ><span aria-hidden="true">{channelsCollapsed ? '›' : '‹'}</span></button>

        <section id="tf-discussions-chat" className="tf-discussions-main" aria-label="Active discussion">
          <div className="tf-discussions-conversation-actions">
            <span>{generalSelected ? 'Project conversation · # General' : 'Project conversation · Task thread'}</span>
            <button
              type="button"
              className="tf-discussions-forge-toggle"
              aria-label={forgeAiOpen ? 'Hide Forge AI' : 'Open Forge AI'}
              aria-pressed={forgeAiOpen}
              disabled={!projectId || (!generalSelected && !activeTask)}
              onClick={() => {
                if (forgeAiOpen) { setForgeAiOpen(false); setContextMode('overview') }
                else { setContextVisible(true); setForgeAiOpen(true); setContextMode('ai') }
              }}
            ><span aria-hidden="true">✦</span> Forge AI</button>
          </div>
          {generalSelected ? <ProjectGeneral
            key={`${organizationId}:${projectId}:general`}
            organizationId={organizationId} projectId={projectId}
            projectName={project?.name ?? 'Project'} userId={user?.id ?? ''} role={role}
            onOpenThread={message => {
              setGeneralThread(message)
              setThreadScope(`${organizationId}:${projectId}`)
              setContextVisible(true)
              setForgeAiOpen(false)
              setContextMode('thread')
              if (isPhoneViewport()) {
                focusContextTab.current = true
                setPhoneContextOpen(true)
              }
            }}
            activeThreadId={contextMode === 'thread' ? scopedGeneralThread?.id : null}
            refreshSignal={replyRefreshSignal}
          /> : <>
          {requestedTask && directLoading && !activeTask && <p role="status" className="tf-discussions-fallback">Opening selected conversation…</p>}
          {requestedTask && directError && <p role="alert" className="tf-discussions-fallback">This task conversation isn't accessible.</p>}
          {!activeTask && !tasksLoading && !directLoading && !directError && <div className="tf-discussions-fallback">
            <h2>Choose a conversation</h2>
            <p>Pick a task from the left to view its messages, replies and pinned updates.</p>
          </div>}
          {activeTask && <TaskCommentsPanel
            key={`${organizationId}:${activeTask.id}`}
            embedded
            task={activeTask}
            organizationId={organizationId}
            avatarDirectory={avatarDirectory}
            role={role}
            onClose={() => setParams({ organizationId, projectId })}
          />}
          </>}
        </section>
        <div role="separator" tabIndex={0} className="tf-discussions-splitter"
          aria-label="Resize chat and Project Hub panels" aria-orientation="vertical"
          aria-controls="tf-discussions-chat tf-project-hub-panel"
          aria-valuemin={35} aria-valuemax={70} aria-valuenow={chatPercent}
          onPointerDown={beginResize} onPointerMove={moveResize}
          onPointerUp={endResize} onPointerCancel={endResize} onLostPointerCapture={() => { resizeActive.current = false }}
          onKeyDown={resizeWithKeyboard} />

        <div id="tf-project-hub-panel" className="tf-discussions-hub-region">
          <div ref={contextSwitcher} className="tf-context-switcher" role="group" aria-label="Project context views">
            <button type="button" aria-pressed={contextMode === 'overview'}
              onClick={() => { setContextMode('overview'); setForgeAiOpen(false) }}>Overview</button>
            <button type="button" aria-pressed={contextMode === 'announcements'}
              onClick={() => { setContextVisible(true); setContextMode('announcements'); setForgeAiOpen(false) }}>Announcements</button>
            <button type="button" aria-pressed={contextMode === 'thread' && !!scopedGeneralThread}
              disabled={!generalSelected || !scopedGeneralThread}
              onClick={() => { setContextVisible(true); setForgeAiOpen(false); setContextMode('thread') }}>Thread</button>
            <button type="button" aria-pressed={contextMode === 'ai' && !!projectId}
              disabled={!projectId || (!generalSelected && !activeTask)}
              onClick={() => { setContextVisible(true); setForgeAiOpen(true); setContextMode('ai') }}>Forge AI</button>
          </div>
          <div className="tf-context-view">
            {contextMode === 'announcements' ? (
              <ProjectAnnouncements
                key={`${organizationId}:${projectId}:announcements`}
                organizationId={organizationId}
                projectId={projectId}
                userId={user?.id ?? ''}
                role={role}
                highlightId={requestedAnnouncement}
              />
            ) : contextMode === 'thread' && generalSelected && scopedGeneralThread ? (
              <ProjectGeneralThreadPanel
                key={`${organizationId}:${projectId}:${scopedGeneralThread.id}`}
                organizationId={organizationId} projectId={projectId} parent={scopedGeneralThread}
                userId={user?.id ?? ''} canModerate={role === 'ADMIN' || role === 'MANAGER'}
                onChanged={() => setReplyRefreshSignal(value => value + 1)}
                onClose={() => { setContextMode('overview'); setForgeAiOpen(false) }}
              />
            ) : contextMode === 'ai' && (generalSelected || activeTask) ? (
              <ForgeAiPanel
                key={`${user?.id ?? ''}:${organizationId}:${projectId}:${activeTask?.id ?? 'project'}`}
                organizationId={organizationId}
                projectId={projectId}
                projectName={project?.name ?? 'Project'}
                taskId={activeTask?.id}
                taskTitle={activeTask?.title}
                onClose={() => { setForgeAiOpen(false); setContextMode('overview') }}
                onJumpToMessage={messageId => {
                  const target = document.getElementById(`tf-discussion-comment-${messageId}`)
                  if (!target) return
                  const reveal = () => {
                    target.scrollIntoView({ behavior: 'smooth', block: 'center' })
                    target.classList.add('tf-discussion-comment-highlight')
                    window.setTimeout(() => target.classList.remove('tf-discussion-comment-highlight'), 1800)
                  }
                  if (isPhoneViewport()) {
                    setPhoneContextOpen(false)
                    phoneContextToggle.current?.focus({ preventScroll: true })
                    window.requestAnimationFrame(reveal)
                  } else {
                    reveal()
                  }
                }}
              />
            ) : (
              <ProjectHubPanel
                organizationId={organizationId} projectId={projectId}
                projectName={project?.name ?? 'Project'}
                isGeneral={generalSelected} selectedTask={activeTask}
                tasks={tasks} totalCount={taskPage?.totalCount}
                onChooseTask={chooseTask} onChooseGeneral={chooseGeneral}
                onOpenAi={() => { setContextVisible(true); setForgeAiOpen(true); setContextMode('ai') }}
              />
            )}
          </div>
        </div>
      </div>}
      {!projectId && !organizationsLoading && !projectsLoading && <div className="tf-discussions-no-project">
        <h2>No accessible project selected</h2>
        <p>Choose a workspace and an active project to open its task conversations.</p>
      </div>}
    </div>
  )
}
