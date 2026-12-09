// In-memory stand-in for the Worker API (worker/index.ts), installed as the global fetch.
// Unit tests use it to check what the app sends and how it handles the replies.
import { expect, vi } from 'vitest'
import { weeksBetween, type Analytics } from '@/types/analytics'
import type { LoggedEvent, TaskEvent } from '@/types/events'
import type { GoogleAccount, SyncResult } from '@/types/google'
import {
  planProjectDelete,
  planProjectSave,
  planTaskDelete,
  planTaskAction,
  planTaskPatch,
  planTaskSave,
  planTasksImport,
  ActionRefused,
  BlockLoop,
  UnknownReference,
  type Plan,
  type State,
} from '@/types/operations'
import type { Project } from '@/types/project'
import type { SuggestItem, SuggestResponse } from '@/types/roadmapSuggest'
import { describeLoop } from '@/types/rules'
import { DEFAULT_SETTINGS, type UserSettings } from '@/types/settings'
import type { Tag } from '@/types/tag'
import type { Task } from '@/types/task'
import type { TelegramStatus } from '@/types/telegram'
import { ACTION_HEADER } from '@/types/usage'

export function fakeApi(
  initial: { projects?: Project[]; tasks?: Task[]; tags?: Tag[]; settings?: UserSettings } = {},
) {
  const data = {
    projects: structuredClone(initial.projects ?? []),
    tasks: structuredClone(initial.tasks ?? []),
    tags: structuredClone(initial.tags ?? []),
  }

  const api = {
    data,
    // When set, every request fails with a 500 and this error message
    failWith: null as string | null,
    // When set too, only requests for this resource (e.g. 'tasks') fail
    failOn: null as string | null,
    // Each request as "METHOD /path", in order
    requests: [] as string[],
    // The X-Pam-Action of each request that had one, in order, as "METHOD /path action"
    actions: [] as string[],
    // Google Calendar: the connected accounts, what a sync answers when there are any, and the
    // tasks it imports
    google: { accounts: [] as GoogleAccount[], results: [] as SyncResult[], imports: [] as Task[] },
    // What task and project saves and deletes logged, as the Worker logs them to task_events
    events: [] as LoggedEvent[],
    // GET and PUT /api/settings
    settings: structuredClone(initial.settings ?? DEFAULT_SETTINGS),
    // The Telegram bot's status, or null when it's off on this deploy (every route answers 404),
    // and the link codes it has handed out
    telegram: null as TelegramStatus | null,
    telegramCodes: [] as { code: string; timeZone: string }[],
    // What GET /api/analytics answers; an empty range for the dates asked when not set
    analytics: null as Analytics | null,
    // What POST /api/roadmap/suggest answers for the items sent ('unavailable' answers 503, as the
    // Worker does when the model fails; none suggests nothing), and the items each request sent
    suggest: null as ((items: SuggestItem[]) => SuggestResponse) | 'unavailable' | null,
    suggested: [] as SuggestItem[][],
    fetch: vi.fn(async (url: string, init?: RequestInit) => {
      const method = init?.method ?? 'GET'
      api.requests.push(`${method} ${url}`)
      const usage = (init?.headers as Record<string, string> | undefined)?.[ACTION_HEADER]
      if (usage) api.actions.push(`${method} ${url} ${usage}`)
      if (api.failWith && (!api.failOn || url.startsWith(`/api/${api.failOn}`))) {
        return Response.json({ error: api.failWith }, { status: 500 })
      }

      if (url === '/api/usage') return new Response(null, { status: 204 })
      if (url === '/api/roadmap/suggest') {
        const { items } = JSON.parse(init!.body as string) as { items: SuggestItem[] }
        api.suggested.push(items)
        if (api.suggest === 'unavailable') return Response.json({ error: 'Suggestions are not available right now' }, { status: 503 })
        return Response.json(api.suggest ? api.suggest(items) : { suggestions: [], complete: true })
      }
      if (url.startsWith('/api/analytics')) {
        const params = new URL(url, 'http://localhost').searchParams
        return Response.json(api.analytics ?? emptyAnalytics(params.get('from')!, params.get('to')!, params.get('tz')!))
      }
      if (url.startsWith('/api/google/')) return googleRoute(method, url.split('/').slice(3))
      if (url === '/api/telegram' || url === '/api/telegram/link-code') return telegramRoute(method, url, init)
      if (url.startsWith('/api/events')) {
        const params = new URL(url, 'http://localhost').searchParams
        const projectId = params.get('projectId') || undefined
        const since = params.get('since') || ''
        return Response.json(api.events.filter((e) => (!projectId || e.projectId === projectId) && e.at >= since))
      }
      if (url === '/api/settings') {
        if (method === 'PUT') api.settings = JSON.parse(init!.body as string)
        return Response.json(api.settings)
      }
      const [, , resource, rawId, action] = url.split('/') as [string, string, keyof typeof data, string?, string?]
      if (resource === 'tasks' && action === 'action') {
        const body = JSON.parse(init!.body as string)
        return applyPlan(() => planTaskAction(data, decodeURIComponent(rawId!), body), { tasks: [], projects: [] })
      }
      if (resource === 'projects' && action === 'import') {
        const body = JSON.parse(init!.body as string)
        if (method !== 'POST' || !('tasks' in body)) return Response.json({ error: 'Body must be { tasks }' }, { status: 400 })
        return applyPlan(() => planTasksImport(data, decodeURIComponent(rawId!), body), { tasks: body.tasks, projects: [] })
      }
      const items: { id: string }[] = data[resource]
      if (method === 'GET') return Response.json(items)
      if (method === 'DELETE') {
        const id = decodeURIComponent(rawId!)
        if (resource === 'tasks') log(planTaskDelete(data, id))
        if (resource === 'projects') log(planProjectDelete(data, id))
        items.splice(items.findIndex((i) => i.id === decodeURIComponent(rawId!)), 1)
        return new Response(null, { status: 204 })
      }

      const body = JSON.parse(init!.body as string)
      const id = decodeURIComponent(rawId!)
      // Task and project saves go through the scheduling rules, and must be wrapped, as in the Worker
      if (resource === 'tasks' && method === 'PATCH') {
        if (!('task' in body)) return Response.json({ error: 'Body must be { task, projectIds?, deliveryDates? }' }, { status: 400 })
        return applyPlan(() => planTaskPatch(data, id, body), { tasks: [], projects: [] })
      }
      if (resource === 'tasks') {
        if (!('task' in body)) return Response.json({ error: 'Body must be { task, projectIds?, deliveryDates? }' }, { status: 400 })
        expect(body.task.id).toBe(id)
        return applyPlan(() => planTaskSave(data, body), { tasks: [body.task], projects: [] })
      }
      if (resource === 'projects') {
        if (!('project' in body)) return Response.json({ error: 'Body must be { project, dueDates?, newTasks? }' }, { status: 400 })
        expect(body.project.id).toBe(id)
        return applyPlan(() => planProjectSave(data, body), { tasks: body.newTasks ?? [], projects: [body.project] })
      }

      expect(body.id).toBe(id)
      upsert(items, body)
      return Response.json(body)
    }),
  }

  function googleRoute(method: string, [action, email]: string[]): Response {
    const { google } = api
    if (method === 'POST' && action === 'sync') {
      if (google.accounts.length === 0) return Response.json([])
      for (const task of google.imports) upsert(data.tasks, task)
      return Response.json(google.results)
    }
    if (method === 'GET' && action === 'accounts') return Response.json(google.accounts)
    if (method === 'DELETE' && action === 'accounts') {
      google.accounts = google.accounts.filter((a) => a.email !== decodeURIComponent(email!))
      return new Response(null, { status: 204 })
    }
    return Response.json({ error: 'Not found' }, { status: 404 })
  }

  function telegramRoute(method: string, url: string, init?: RequestInit): Response {
    const status = api.telegram
    if (!status) return Response.json({ error: 'Not found' }, { status: 404 })
    if (url === '/api/telegram/link-code') {
      const { timeZone } = JSON.parse(init!.body as string)
      const code = `code${api.telegramCodes.length + 1}`
      api.telegramCodes.push({ code, timeZone })
      return Response.json({ code, url: `https://t.me/${status.botUsername}?start=${code}`, expiresAt: '2026-11-16T09:10:00.000Z' })
    }
    if (method === 'GET') return Response.json(status)
    if (method === 'PUT') {
      if (!status.linked) return Response.json({ error: 'This account isn’t linked to a Telegram chat' }, { status: 409 })
      api.telegram = { ...status, ...JSON.parse(init!.body as string) }
      return Response.json(api.telegram)
    }
    api.telegram = { linked: false, botUsername: status.botUsername }
    return new Response(null, { status: 204 })
  }

  // Stores what a planned save changes and replies as the Worker does: the changes, a 400 for an
  // unknown id, or a 409 naming the first clash, using the names in `saving` over the stored ones
  function applyPlan(plan: () => Plan, saving: State): Response {
    let result: Plan
    try {
      result = plan()
    } catch (e) {
      if (e instanceof UnknownReference) return Response.json({ error: e.message }, { status: 400 })
      if (e instanceof ActionRefused) return Response.json({ error: e.message, ...e.sentence }, { status: 400 })
      if (e instanceof BlockLoop) {
        const name = (id: string) => [...saving.tasks, ...data.tasks].find((t) => t.id === id)?.name ?? id
        const error = `This would make a loop of blocking tasks: ${describeLoop(e.loop, name)}`
        return Response.json({ error, loop: e.loop }, { status: 400 })
      }
      throw e
    }
    if (!result.ok) {
      const { taskId, projectId, dueDate, deliveryDate } = result.clashes[0]!
      const name = (items: { id: string; name: string }[], id: string) => items.find((i) => i.id === id)?.name ?? id
      const taskName = name([...saving.tasks, ...data.tasks], taskId)
      const projectName = name([...saving.projects, ...data.projects], projectId)
      const error = `"${taskName}" is due ${dueDate}, after "${projectName}"'s delivery date (${deliveryDate})`
      return Response.json({ error, clashes: result.clashes }, { status: 409 })
    }
    for (const task of result.changes.tasks) upsert(data.tasks, task)
    for (const project of result.changes.projects) upsert(data.projects, project)
    log(result.events)
    return Response.json(result.changes)
  }

  function log(events: TaskEvent[]) {
    const at = new Date().toISOString()
    for (const event of events) api.events.push({ ...event, id: api.events.length + 1, at })
  }

  vi.stubGlobal('fetch', api.fetch)
  return api
}

// Replaces the item with the same id, or adds it at the end
function upsert<T extends { id: string }>(items: T[], item: T) {
  const index = items.findIndex((i) => i.id === item.id)
  if (index === -1) items.push(item)
  else items[index] = item
}

// Analytics with nothing counted, for a range with no history in it
export function emptyAnalytics(from: string, to: string, timeZone = 'UTC'): Analytics {
  const weeks = weeksBetween(from, to)
  const deadlines = { onTime: 0, late: 0, noDate: 0, onTimePercent: null }
  const extensions = { count: 0, daysAdded: 0, taskCount: 0, taskDays: 0, deliveryCount: 0, deliveryDays: 0 }
  return {
    from,
    to,
    timeZone,
    historyStartedOn: null,
    weeks,
    completion: { total: { completed: 0, reopened: 0 }, weekly: weeks.map((week) => ({ week, completed: 0, reopened: 0 })), byProject: [] },
    deadlines: {
      total: deadlines,
      weekly: weeks.map((week) => ({ week, ...deadlines })),
      byProject: [],
      projects: { total: deadlines, items: [] },
    },
    extensions: { total: extensions, weekly: weeks.map((week) => ({ week, ...extensions })), byProject: [] },
  }
}
