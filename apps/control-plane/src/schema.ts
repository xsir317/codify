import type { ThreadState } from './thread-state.ts'
import type { Profile, Metric, ContextSnapshot } from '../../../packages/shared/src/context.ts'
import type { Draft, Ownership } from '../../../packages/shared/src/assets.ts'
import { boolean, integer, jsonb, pgTable, primaryKey, text, timestamp, uuid } from 'drizzle-orm/pg-core'
import type {
  Attempt,
  Project,
  Revision,
  Role,
  TaskEvent,
  TaskStatus,
  Workflow,
} from '../../../packages/shared/src/model.ts'

export const projects = pgTable('projects', {
  id: text().primaryKey(),
  data: jsonb().$type<Project>().notNull(),
})
export const roles = pgTable(
  'role_bindings',
  {
    projectId: text('project_id').notNull(),
    actorId: text('actor_id').notNull(),
    data: jsonb().$type<Role>().notNull(),
  },
  (t) => [primaryKey({ columns: [t.projectId, t.actorId] })],
)
export const tasks = pgTable('tasks', {
  id: uuid().primaryKey(),
  projectId: text('project_id').notNull(),
  actorId: text('actor_id').notNull(),
  status: text().$type<TaskStatus>().notNull(),
  workflow: jsonb().$type<Workflow>().notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull(),
  version: integer().notNull(),
})
export const revisions = pgTable('task_revisions', {
  id: uuid().primaryKey(),
  taskId: uuid('task_id').notNull(),
  ordinal: integer().notNull(),
  data: jsonb().$type<Revision>().notNull(),
})
export const attempts = pgTable('task_attempts', {
  id: uuid().primaryKey(),
  taskId: uuid('task_id').notNull(),
  revisionId: uuid('revision_id').notNull(),
  ordinal: integer().notNull(),
  active: boolean().notNull(),
  data: jsonb().$type<Attempt>().notNull(),
})
export const events = pgTable(
  'task_events',
  {
    taskId: uuid('task_id').notNull(),
    seq: integer().notNull(),
    data: jsonb().$type<TaskEvent>().notNull(),
  },
  (t) => [primaryKey({ columns: [t.taskId, t.seq] })],
)
export const imports = pgTable('asset_imports', {
  id: uuid().primaryKey(),
  projectId: text('project_id').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  state: text().notNull(),
  data: jsonb().$type<Draft>().notNull(),
})
export const assetRules = pgTable('asset_rules', {
  projectId: text('project_id').primaryKey(),
  version: integer().notNull(),
  rules: jsonb().$type<Ownership[]>().notNull(),
})
export const roleChanges = pgTable('role_changes', {
  projectId: text('project_id').notNull(),
  actorId: text('actor_id').notNull(),
  version: integer().notNull(),
  changedBy: text('changed_by').notNull(),
  pageDev: boolean('page_dev').notNull(),
})
export const profiles = pgTable('project_context', {
  projectId: text('project_id').primaryKey(),
  version: integer().notNull(),
  profile: jsonb().$type<Profile>().notNull(),
  metrics: jsonb().$type<Metric[]>().notNull(),
  author: text().notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
})
export const metricEvents = pgTable(
  'metric_events',
  {
    projectId: text('project_id').notNull(),
    eventId: uuid('event_id').notNull(),
    digest: text().notNull(),
    actorId: text('actor_id').notNull(),
    data: jsonb().$type<Metric>().notNull(),
    receivedAt: timestamp('received_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [primaryKey({ columns: [t.projectId, t.eventId] })],
)
export const snapshots = pgTable('context_snapshots', {
  id: uuid().primaryKey(),
  projectId: text('project_id').notNull(),
  reviewId: uuid('review_id').notNull(),
  data: jsonb().$type<ContextSnapshot>().notNull(),
})
export const threads = pgTable('threads', {
  id: uuid().primaryKey(),
  actorId: text('actor_id').notNull(),
  projectId: text('project_id').notNull(),
  firstMessage: uuid('first_message').notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull(),
  data: jsonb().$type<ThreadState>().notNull(),
})
export const agentSessions = pgTable('agent_sessions', {
  providerSession: text('provider_session').unique(),
  engine: text().notNull().default('mock-opencode'),
  bindingId: uuid('binding_id').primaryKey(),
  threadId: uuid('thread_id')
    .notNull()
    .references(() => threads.id, { onDelete: 'cascade' }),
  nativeId: uuid('native_id').notNull().unique(),
  readScope: text('read_scope').notNull(),
  lastUsedAt: timestamp('last_used_at', { withTimezone: true }).notNull(),
  endedAt: timestamp('ended_at', { withTimezone: true }),
  endReason: text('end_reason').$type<'expired' | 'closed' | 'lost' | 'replaced'>(),
  cleanedAt: timestamp('cleaned_at', { withTimezone: true }),
})
export const mockAgentSessions = pgTable('mock_agent_sessions', {
  id: uuid().primaryKey(),
  threadId: uuid('thread_id')
    .notNull()
    .references(() => threads.id, { onDelete: 'cascade' }),
  bindingId: uuid('binding_id').notNull().unique(),
  turns: integer().notNull(),
  lastMessageId: uuid('last_message_id'),
})

export const agentRequests = pgTable('agent_requests', {
  id: uuid().primaryKey(),
  threadId: uuid('thread_id')
    .notNull()
    .references(() => threads.id, { onDelete: 'cascade' }),
  messageId: uuid('message_id').notNull(),
  selection: jsonb().$type<import('../../../packages/shared/src/dispatch.ts').AgentTarget>().notNull(),
})

export const openCodeNodes = pgTable('opencode_nodes', {
  projectId: text('project_id')
    .primaryKey()
    .references(() => projects.id, { onDelete: 'cascade' }),
  version: text().notNull(),
  seenAt: timestamp('seen_at', { withTimezone: true }).notNull(),
})

export const agentSettings = pgTable('agent_settings', {
  projectId: text('project_id')
    .primaryKey()
    .references(() => projects.id, { onDelete: 'cascade' }),
  data: jsonb().$type<import('../../../packages/shared/src/agent-catalog.ts').AgentSettings>().notNull(),
})
export const agentFiles = pgTable('agent_files', {
  id: uuid().primaryKey(),
  projectId: text('project_id')
    .notNull()
    .references(() => projects.id, { onDelete: 'cascade' }),
  actorId: text('actor_id').notNull(),
  roleVersion: integer('role_version').notNull(),
  threadId: uuid('thread_id').references(() => threads.id, { onDelete: 'cascade' }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  data: jsonb().$type<import('../../../packages/shared/src/agent-files.ts').AgentFile>().notNull(),
  content: text().notNull(),
})
