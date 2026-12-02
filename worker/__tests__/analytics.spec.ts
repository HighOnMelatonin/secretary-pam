// Integration tests for GET /api/analytics (worker/analytics.ts). History is seeded by real saves
// through the API, so the triggers write it as they do in use; the one exception is the week
// boundary, which needs a tick at a set time, and the API stamps history with D1's own clock.
// That the route counts by the same rules as analytics/queries.sql is checked in queries.spec.ts.
import { createExecutionContext, env, SELF, waitOnExecutionContext } from 'cloudflare:test'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Analytics } from '../../src/types/analytics'
import { createEmptyProject, type Project } from '../../src/types/project'
import { createEmptyTask, type Task } from '../../src/types/task'
import { addDays } from '../../src/types/upcoming'
import { timing } from '../googleCalendar'
import { localDate } from '../analytics'
import worker from '../index'
import { call, signUp } from './helpers'

const TZ = 'Asia/Singapore'
let session: string
let today: string

beforeEach(async () => {
  session = await signUp()
  today = localDate(TZ, new Date())
})

afterEach(() => vi.restoreAllMocks())

const saveProject = (project: Project, cookie = session) => call('PUT', `projects/${project.id}`, { project }, cookie)
const saveTask = (task: Task, extra: Record<string, unknown> = {}, cookie = session) =>
  call('PUT', `tasks/${task.id}`, { task, ...extra }, cookie)
const patchTask = (id: string, task: Record<string, unknown>, cookie = session) => call('PATCH', `tasks/${id}`, { task }, cookie)

const project = (id: string, fields: Partial<Project> = {}): Project => ({ ...createEmptyProject(), id, name: id, ...fields })
const task = (id: string, fields: Partial<Task> = {}): Task => ({ ...createEmptyTask(), id, name: id, ...fields })

// A project with one task in it, which every test needs
async function setUp(cookie = session) {
  expect((await saveProject(project('Thesis'), cookie)).status).toBe(200)
}
async function addTask(id: string, fields: Partial<Task> = {}, projectIds = ['Thesis'], cookie = session) {
  expect((await saveTask(task(id, fields), { projectIds }, cookie)).status).toBe(200)
}

async function analytics(query = '', cookie = session): Promise<Analytics> {
  const response = await call('GET', `analytics?tz=${encodeURIComponent(TZ)}${query}`, undefined, cookie)
  expect(response.status, JSON.stringify(response.body)).toBe(200)
  return response.body
}

const thisWeek = (a: Analytics) => a.weeks.at(-1)!
const weekOf = <T extends { week: string }>(weekly: T[], week: string) => weekly.find((w) => w.week === week)!

describe('GET /api/analytics', () => {
  it('counts a tick once, and a reopening as one, overall, in its week and for its project', async () => {
    await setUp()
    await addTask('a')
    await addTask('b') // so ticking a off doesn't complete the project
    expect((await patchTask('a', { completed: true })).status).toBe(200)
    await patchTask('a', { name: 'renamed' }) // a change that isn't a tick
    await patchTask('a', { completed: false })

    const result = await analytics()
    expect(result.completion.total).toEqual({ completed: 1, reopened: 1 })
    expect(weekOf(result.completion.weekly, thisWeek(result))).toEqual({ week: thisWeek(result), completed: 1, reopened: 1 })
    expect(result.completion.byProject).toEqual([{ projectId: 'Thesis', name: 'Thesis', archived: false, completed: 1, reopened: 1 }])
  })

  it('judges a task done the day after its due date late, and counts one with no due date apart', async () => {
    await setUp()
    await addTask('late', { dueDate: addDays(today, -1) })
    await addTask('onTime', { dueDate: today })
    await addTask('undated')
    await addTask('open') // keeps the project from completing
    for (const id of ['late', 'onTime', 'undated']) await patchTask(id, { completed: true })

    const { deadlines } = await analytics()
    expect(deadlines.total).toEqual({ onTime: 1, late: 1, noDate: 1, onTimePercent: 50 })
    expect(deadlines.byProject).toEqual([
      { projectId: 'Thesis', name: 'Thesis', archived: false, onTime: 1, late: 1, noDate: 1, onTimePercent: 50 },
    ])
    expect(deadlines.projects.items).toEqual([])
  })

  it('judges a project completed by ticking off its last task against its delivery date', async () => {
    await saveProject(project('Thesis', { deliveryDate: addDays(today, 7) }))
    await addTask('last')
    await patchTask('last', { completed: true }) // archives the project in the same save

    const { deadlines } = await analytics()
    expect(deadlines.projects.items).toEqual([
      { projectId: 'Thesis', name: 'Thesis', archived: true, doneOn: today, deadline: addDays(today, 7), status: 'on time' },
    ])
    expect(deadlines.projects.total).toEqual({ onTime: 1, late: 0, noDate: 0, onTimePercent: 100 })
  })

  it('counts a due date moved 3 days later as one extension of +3, and not one moved earlier or a start date', async () => {
    await setUp()
    await addTask('a', { dueDate: addDays(today, 10) })
    await patchTask('a', { dueDate: addDays(today, 13) }) // +3
    await patchTask('a', { dueDate: addDays(today, 11) }) // earlier
    await patchTask('a', { startDate: addDays(today, 2) }) // a start date
    await patchTask('a', { startDate: addDays(today, 5) }) // moved later, still not an extension
    await saveProject(project('Thesis', { deliveryDate: addDays(today, 20), taskIds: ['a'] })) // a first delivery date
    await saveProject(project('Thesis', { deliveryDate: addDays(today, 22), taskIds: ['a'] })) // +2

    const { extensions } = await analytics()
    const expected = { count: 2, daysAdded: 5, taskCount: 1, taskDays: 3, deliveryCount: 1, deliveryDays: 2 }
    expect(extensions.total).toEqual(expected)
    expect(extensions.byProject).toEqual([{ projectId: 'Thesis', name: 'Thesis', archived: false, ...expected }])
  })

  it('counts a task in no project under (no project), and only in the totals once when it is in two', async () => {
    await setUp()
    await saveProject(project('Garden'))
    await addTask('both', { dueDate: addDays(today, 5) }, ['Thesis', 'Garden'])
    await addTask('neither', {}, [])
    await addTask('keepThesisOpen')
    await addTask('keepGardenOpen', {}, ['Garden'])
    await patchTask('both', { completed: true })
    await patchTask('neither', { completed: true })

    const { completion, deadlines } = await analytics()
    expect(completion.total.completed).toBe(2)
    expect(completion.byProject.map((p) => [p.name, p.completed])).toEqual([
      ['(no project)', 1],
      ['Garden', 1],
      ['Thesis', 1],
    ])
    expect(deadlines.total).toEqual({ onTime: 1, late: 0, noDate: 1, onTimePercent: 100 })
  })

  it('leaves out errands', async () => {
    await setUp()
    await addTask('keepOpen')
    const errand = task('errand', { kind: 'errand', dueDate: addDays(today, 3) })
    expect((await saveTask(errand, { today })).status).toBe(200)
    await patchTask('errand', { dueDate: addDays(today, 6) })
    await patchTask('errand', { completed: true })

    const result = await analytics()
    expect(result.completion.total).toEqual({ completed: 0, reopened: 0 })
    expect(result.deadlines.total.noDate + result.deadlines.total.onTime + result.deadlines.total.late).toBe(0)
    expect(result.extensions.total.count).toBe(0)
    expect(result.historyStartedOn).toBe(today) // the saves were still logged
  })

  it('leaves out tasks imported from Google Calendar', async () => {
    fakeGoogle(addDays(today, 4))
    vi.spyOn(timing, 'sleep').mockResolvedValue()
    const toGoogle = new URL((await visit('google/connect')).headers.get('Location')!)
    await visit(`google/callback?state=${toGoogle.searchParams.get('state')}&code=good-code`)
    expect((await call('POST', 'google/sync', {}, session)).status).toBe(200)
    const imported = ((await call('GET', 'tasks', undefined, session)).body as Task[]).find((t) => t.name === 'Dentist')!
    expect(imported).toBeDefined()

    await setUp()
    await addTask('keepOpen')
    // Put in a project, moved later and ticked off: none of it counts
    await saveTask({ ...imported, dueDate: addDays(today, 6) }, { projectIds: ['Thesis'] })
    await patchTask(imported.id, { completed: true })

    const result = await analytics()
    expect(result.completion.total.completed).toBe(0)
    expect(result.extensions.total.count).toBe(0)
    expect(result.deadlines.byProject).toEqual([])
  })

  it("never shows another account's data, even when asked for its project", async () => {
    const theirs = await signUp('other@example.com')
    await saveProject(project('Theirs'), theirs)
    await addTask('t1', { dueDate: addDays(today, 2) }, ['Theirs'], theirs)
    await addTask('t2', {}, ['Theirs'], theirs)
    await patchTask('t1', { dueDate: addDays(today, 5) }, theirs)
    await patchTask('t1', { completed: true }, theirs)

    for (const query of ['', '&projectId=Theirs']) {
      const mine = await analytics(query)
      expect(mine.completion.total.completed).toBe(0)
      expect(mine.completion.byProject).toEqual([])
      expect(mine.deadlines.byProject).toEqual([])
      expect(mine.extensions.byProject).toEqual([])
    }
    expect((await analytics('', theirs)).completion.total.completed).toBe(1)
  })

  it('keeps to one project when asked', async () => {
    await setUp()
    await saveProject(project('Garden'))
    await addTask('a')
    await addTask('b', {}, ['Garden'])
    await addTask('keepThesisOpen')
    await addTask('keepGardenOpen', {}, ['Garden'])
    await patchTask('a', { completed: true })
    await patchTask('b', { completed: true })

    const garden = await analytics('&projectId=Garden')
    expect(garden.completion.total.completed).toBe(1)
    expect(garden.completion.byProject.map((p) => p.name)).toEqual(['Garden'])
  })

  it('puts a tick at 23:30 local on a Sunday in that week, and one at 00:30 on Monday in the next', async () => {
    await setUp()
    await addTask('a')
    await addTask('keepOpen')
    await patchTask('a', { completed: true })
    // The real tick, copied to two set times in a range long past, so the real one is outside it
    // (2025-11-30 is a Sunday; Singapore is UTC+8). The API stamps history with D1's clock, which
    // a test can't set, so this is the one place rows are added by hand, as copies of a row the
    // triggers wrote.
    const tick = await env.DB.prepare("SELECT id FROM history WHERE table_name = 'tasks' AND row_key = 'a' AND op = 'update'").first<number>('id')
    await env.DB.batch(
      ['2025-11-30T15:30:00.000Z', '2025-11-30T16:30:00.000Z'].map((at) =>
        env.DB.prepare(
          `INSERT INTO history (user_id, at, table_name, row_key, op, source, data, old_data)
           SELECT user_id, ?1, table_name, row_key, op, source, data, old_data FROM history WHERE id = ?2`,
        ).bind(at, tick),
      ),
    )

    const result = await analytics('&from=2025-11-17&to=2025-12-07')
    expect(result.weeks).toEqual(['2025-11-17', '2025-11-24', '2025-12-01'])
    expect(result.completion.weekly.map((w) => [w.week, w.completed])).toEqual([
      ['2025-11-17', 0],
      ['2025-11-24', 1], // Sunday 23:30
      ['2025-12-01', 1], // Monday 00:30
    ])
    // The same instants in UTC are both on Sunday
    const utc = await call('GET', 'analytics?tz=UTC&from=2025-11-17&to=2025-12-07', undefined, session)
    expect(utc.body.completion.weekly.map((w: { completed: number }) => w.completed)).toEqual([0, 2, 0])
  })

  it('defaults to the last 12 weeks up to the local today, and says when history started', async () => {
    await setUp()
    const result = await analytics()
    expect(result.to).toBe(today)
    expect(result.weeks).toHaveLength(12)
    expect(result.from).toBe(result.weeks[0])
    expect(result.timeZone).toBe(TZ)
    expect(result.historyStartedOn).toBe(today)
  })

  it('refuses a missing time zone, bad dates, a backwards or too long range, and anything but GET', async () => {
    for (const query of [
      '',
      '?tz=Mars/Olympus',
      `?tz=${TZ}&from=2026-02-30`,
      `?tz=${TZ}&from=2026-12-01&to=2026-11-01`,
      `?tz=${TZ}&from=2024-01-01&to=2026-12-01`,
      `?tz=${TZ}&projectId=${'x'.repeat(1000)}`,
    ]) {
      expect((await call('GET', `analytics${query}`, undefined, session)).status, query).toBe(400)
    }
    expect((await call('POST', `analytics?tz=${TZ}`, {}, session)).status).toBe(405)
    expect((await call('GET', `analytics?tz=${TZ}`)).status).toBe(401)
  })

  it('is not counted in usage_counts', async () => {
    const ctx = createExecutionContext()
    const request = new Request(`http://localhost/api/analytics?tz=${TZ}`, { headers: { Cookie: session } })
    const response = await worker.fetch(request as Request<unknown, IncomingRequestCfProperties>, env as unknown as Env, ctx)
    await waitOnExecutionContext(ctx)
    expect(response.status).toBe(200)
    expect(await env.DB.prepare('SELECT count(*) AS n FROM usage_counts').first('n')).toBe(0)
  })
})

// A request the browser makes by following a link or redirect
const visit = (path: string) => SELF.fetch(`http://localhost/api/${path}`, { headers: { Cookie: session }, redirect: 'manual' })

// Google as far as connecting one account and syncing one calendar with one all-day event on
// `date` uses it (google.spec.ts has the full fake)
function fakeGoogle(date: string) {
  const scope = 'openid email https://www.googleapis.com/auth/calendar.calendarlist.readonly https://www.googleapis.com/auth/calendar.events.readonly'
  const idToken = `h.${btoa(JSON.stringify({ email: 'me@gmail.com', email_verified: true })).replace(/=+$/, '')}.s`
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input))
    if (url.href === 'https://oauth2.googleapis.com/token') {
      return Response.json({ access_token: 'access', refresh_token: 'refresh', scope, id_token: idToken })
    }
    if (url.pathname === '/calendar/v3/users/me/calendarList') return Response.json({ items: [{ id: 'primary', selected: true }] })
    if (url.href === 'https://www.googleapis.com/batch/calendar/v3') {
      const calls = [...String(init!.body).matchAll(/Content-ID: <([^>]+)>/g)]
      const event = { id: 'e1', summary: 'Dentist', start: { date }, end: { date: addDays(date, 1) } }
      const parts = calls.map(
        ([, id]) =>
          `--reply\r\nContent-Type: application/http\r\nContent-ID: <response-${id}>\r\n\r\nHTTP/1.1 200 OK\r\nContent-Type: application/json\r\n\r\n${JSON.stringify({ items: [event] })}\r\n`,
      )
      return new Response(`${parts.join('')}--reply--\r\n`, { headers: { 'Content-Type': 'multipart/mixed; boundary=reply' } })
    }
    throw new Error(`Unexpected request to ${url}`)
  })
}
