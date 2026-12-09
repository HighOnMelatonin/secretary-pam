// Integration tests: HTTP requests through the Worker's entry point, against a real D1
// database with the tables from migrations/ (emptied before each test by setup.ts). Each test
// is signed in to a new account with no tags; auth.spec.ts covers signing in itself.
import { env, SELF } from 'cloudflare:test'
import { beforeEach, describe, it, expect } from 'vitest'
import type { LoggedEvent } from '../../src/types/events'
import type { ProjectSave, TaskSave } from '../../src/types/operations'
import type { Project } from '../../src/types/project'
import { parseRoadmap } from '../../src/types/roadmap'
import { planRows, planTasks } from '../../src/types/roadmapPlan'
import type { Tag } from '../../src/types/tag'
import type { Task } from '../../src/types/task'
import * as helpers from './helpers'

let session: string

beforeEach(async () => {
  session = await helpers.signUp()
  await env.DB.prepare('DELETE FROM tags').run()
})

const call = async (method: string, path: string, body?: unknown) => {
  const { status, body: reply } = await helpers.call(method, path, body, session)
  return { status, body: reply }
}

const listTasks = async (): Promise<Task[]> => (await call('GET', 'tasks')).body
const listProjects = async (): Promise<Project[]> => (await call('GET', 'projects')).body
// Saves with no extras, replying with the Changes
const saveTask = (task: Task) => call('PUT', `tasks/${task.id}`, { task })
const saveProject = (project: Project) => call('PUT', `projects/${project.id}`, { project })
// Saves with extras as well
const planTask = (save: TaskSave) => call('PUT', `tasks/${save.task.id}`, save)
const planProject = (save: ProjectSave) => call('PUT', `projects/${save.project.id}`, save)

const task = (id: string, fields: Partial<Task> = {}): Task => ({
  id,
  name: `Task ${id}`,
  description: '',
  dueDate: null,
  relations: [],
  priority: 'medium',
  completed: false,
  ...fields,
})

const project = (id: string, fields: Partial<Project> = {}): Project => ({
  id,
  name: `Project ${id}`,
  description: '',
  deliveryDate: null,
  taskIds: [],
  priority: 'medium',
  links: [],
  tagIds: [],
  ...fields,
})

const listTags = async (): Promise<Tag[]> => (await call('GET', 'tags')).body
// color may be left out, as the API allows
const saveTag = (tag: Omit<Tag, 'color'> & { color?: string }) => call('PUT', `tags/${tag.id}`, tag)

const count = async (table: string) =>
  (await env.DB.prepare(`SELECT count(*) AS n FROM ${table}`).first<{ n: number }>())!.n

describe('routing', () => {
  it.each([
    ['GET', 'projects'],
    ['GET', 'tasks'],
    ['GET', 'tags'],
    ['PUT', 'tasks/a'],
    ['DELETE', 'projects/p'],
  ])('answers 401 for %s /api/%s when not signed in', async (method, path) => {
    const response = await helpers.call(method, path, method === 'PUT' ? { task: task('a') } : undefined)
    expect(response.status).toBe(401)
    expect(await count('tasks')).toBe(0)
  })

  it('answers 401 for a session cookie that does not exist', async () => {
    expect((await helpers.call('GET', 'tasks', undefined, 'pam_session=forged')).status).toBe(401)
  })

  it('starts with no projects or tasks', async () => {
    expect(await call('GET', 'projects')).toEqual({ status: 200, body: [] })
    expect(await call('GET', 'tasks')).toEqual({ status: 200, body: [] })
  })

  it.each([['users'], ['tasks/a/b'], ['']])('answers 404 for /api/%s', async (path) => {
    expect((await call('GET', path)).status).toBe(404)
  })

  it.each([
    ['POST', 'tasks'],
    ['PUT', 'tasks'],
    ['GET', 'tasks/a'],
    ['PATCH', 'projects/a'],
  ])('answers 405 for %s /api/%s', async (method, path) => {
    expect((await call(method, path)).status).toBe(405)
  })

  it('decodes ids in the URL', async () => {
    const t = task('id with spaces/and slash')
    expect((await call('PUT', `tasks/${encodeURIComponent(t.id)}`, { task: t })).status).toBe(200)
    expect(await listTasks()).toEqual([t])
  })
})

describe('tasks', () => {
  it('stores every field and returns it unchanged', async () => {
    await saveTask(task('b'))
    await saveTask(task('c'))
    const t = task('a', {
      name: 'Write report',
      description: 'line 1\nline 2',
      dueDate: '2026-11-02',
      relations: [
        { taskId: 'c', type: 'blocks' },
        { taskId: 'b', type: 'subtask_of' },
      ],
      priority: 'urgent',
      completed: true,
    })

    expect(await saveTask(t)).toEqual({ status: 200, body: { tasks: [t], projects: [] } })
    expect((await listTasks()).find((x) => x.id === 'a')).toEqual(t)
  })

  it('stores each field in its own column and relations in their own table', async () => {
    await saveTask(task('b'))
    await saveTask(task('a', { name: 'A', dueDate: '2026-11-02', priority: 'high', completed: true, relations: [{ taskId: 'b', type: 'blocks' }] }))

    expect(await env.DB.prepare("SELECT name, due_date, priority, completed FROM tasks WHERE id = 'a'").first()).toEqual({
      name: 'A',
      due_date: '2026-11-02',
      priority: 'high',
      completed: 1,
    })
    expect((await env.DB.prepare('SELECT task_id, related_task_id, type, position FROM task_relations').all()).results).toEqual([
      { task_id: 'a', related_task_id: 'b', type: 'blocks', position: 0 },
    ])
  })

  it('drops fields that are not part of a task', async () => {
    const response = await call('PUT', 'tasks/a', { task: { ...task('a'), extra: 'ignored' } })
    expect(response.body).toEqual({ tasks: [task('a')], projects: [] })
  })

  it('lists tasks in the order they were created, and updating keeps that order', async () => {
    await saveTask(task('z'))
    await saveTask(task('a'))
    await saveTask(task('z', { name: 'Updated' }))
    expect((await listTasks()).map((t) => t.id)).toEqual(['z', 'a'])
  })

  it('replaces relations when a task is saved again', async () => {
    await saveTask(task('b'))
    await saveTask(task('c'))
    await saveTask(task('a', { relations: [{ taskId: 'b', type: 'blocks' }] }))
    await saveTask(task('a', { relations: [{ taskId: 'c', type: 'related_to' }] }))

    expect((await listTasks()).find((t) => t.id === 'a')!.relations).toEqual([{ taskId: 'c', type: 'related_to' }])
    expect(await count('task_relations')).toBe(1)
  })

  it('keeps created_at and moves updated_at when a task is updated', async () => {
    await saveTask(task('a'))
    const before = await env.DB.prepare("SELECT created_at, updated_at FROM tasks WHERE id = 'a'").first<{ created_at: string; updated_at: string }>()
    await new Promise((resolve) => setTimeout(resolve, 5))
    await saveTask(task('a', { name: 'Renamed' }))
    const after = await env.DB.prepare("SELECT created_at, updated_at FROM tasks WHERE id = 'a'").first<{ created_at: string; updated_at: string }>()

    expect(after!.created_at).toBe(before!.created_at)
    expect(after!.updated_at > before!.updated_at).toBe(true)
  })

  it('keeps a task in its projects when the task is updated', async () => {
    await saveTag({ id: 'archive', name: 'Archive' }) // completing the task archives the project
    await saveTask(task('a'))
    await saveProject(project('p', { taskIds: ['a'] }))
    expect((await saveTask(task('a', { name: 'Renamed', completed: true }))).status).toBe(200)

    expect((await listProjects())[0]!.taskIds).toEqual(['a'])
  })
})

describe('projects', () => {
  it('stores every field and returns it unchanged, keeping array order', async () => {
    await saveTask(task('t1'))
    await saveTask(task('t2'))
    const p = project('p', {
      name: 'Thesis',
      description: 'Final year project',
      deliveryDate: '2027-01-18',
      taskIds: ['t2', 't1'],
      priority: 'urgent',
      links: [
        { label: 'Repo', url: 'https://example.com/repo' },
        { label: 'Docs', url: 'https://example.com/docs' },
      ],
    })

    expect(await saveProject(p)).toEqual({ status: 200, body: { tasks: [], projects: [p] } })
    expect(await listProjects()).toEqual([p])
  })

  it('replaces tasks and links when a project is saved again', async () => {
    await saveTask(task('t1'))
    await saveTask(task('t2'))
    await saveProject(project('p', { taskIds: ['t1', 't2'], links: [{ label: 'A', url: 'https://a' }, { label: 'B', url: 'https://b' }] }))
    await saveProject(project('p', { taskIds: ['t2'], links: [{ label: 'C', url: 'https://c' }] }))

    expect(await listProjects()).toEqual([project('p', { taskIds: ['t2'], links: [{ label: 'C', url: 'https://c' }] })])
    expect(await count('project_tasks')).toBe(1)
    expect(await count('project_links')).toBe(1)
  })

  it('lets a task belong to several projects', async () => {
    await saveTask(task('t'))
    await saveProject(project('p1', { taskIds: ['t'] }))
    await saveProject(project('p2', { taskIds: ['t'] }))

    expect((await listProjects()).map((p) => p.taskIds)).toEqual([['t'], ['t']])
  })
})

describe('tags', () => {
  it('stores tags and lists them by name, ignoring case', async () => {
    await saveTag({ id: 'w', name: 'work' })
    expect(await saveTag({ id: 's', name: 'School (SUTD)' })).toEqual({ status: 200, body: { id: 's', name: 'School (SUTD)', color: '#343ca6' } })
    await saveTag({ id: 'p', name: 'Personal' })

    expect((await listTags()).map((t) => t.name)).toEqual(['Personal', 'School (SUTD)', 'work'])
  })

  it('trims names and renames a tag when saved again', async () => {
    await saveTag({ id: 'w', name: 'Work' })
    expect((await saveTag({ id: 'w', name: '  Job  ' })).body).toEqual({ id: 'w', name: 'Job', color: '#343ca6' })
    expect(await listTags()).toEqual([{ id: 'w', name: 'Job', color: '#343ca6' }])
  })

  it('stores a colour, and keeps it when a save leaves the colour out', async () => {
    expect((await saveTag({ id: 'w', name: 'Work', color: '#17646a' })).body).toEqual({ id: 'w', name: 'Work', color: '#17646a' })
    expect((await saveTag({ id: 'w', name: 'Work', color: '#F5D76E' })).body.color).toBe('#f5d76e') // stored in lower case
    expect((await saveTag({ id: 'w', name: 'Job' })).body).toEqual({ id: 'w', name: 'Job', color: '#f5d76e' })
    expect(await listTags()).toEqual([{ id: 'w', name: 'Job', color: '#f5d76e' }])
  })

  it('rejects a name another tag already has, ignoring case', async () => {
    await saveTag({ id: 'w', name: 'Work' })
    await saveTag({ id: 'p', name: 'Personal' })

    expect(await saveTag({ id: 'x', name: 'WORK' })).toEqual({
      status: 400,
      body: { error: 'There is already a tag with that name' },
    })
    expect((await saveTag({ id: 'p', name: 'work' })).status).toBe(400)
    expect((await listTags()).map((t) => t.name)).toEqual(['Personal', 'Work'])
  })

  it.each<[string, unknown]>([
    ['a blank name', { id: 't', name: '  ' }],
    ['no name', { id: 't' }],
    ['an id that does not match the URL', { id: 'other', name: 'Work' }],
    ['a colour name', { id: 't', name: 'Work', color: 'red' }],
    ['a short hex colour', { id: 't', name: 'Work', color: '#fff' }],
    ['a hex colour without its #', { id: 't', name: 'Work', color: '343ca6' }],
    ['CSS after the colour', { id: 't', name: 'Work', color: '#343ca6; background: url(x)' }],
    ['a colour that is not a string', { id: 't', name: 'Work', color: 0x343ca6 }],
  ])('rejects a tag with %s', async (_, body) => {
    expect((await call('PUT', 'tags/t', body)).status).toBe(400)
    expect(await listTags()).toEqual([])
  })

  it("stores a project's tags in order and changes them", async () => {
    await saveTag({ id: 'w', name: 'Work' })
    await saveTag({ id: 's', name: 'School' })
    await saveProject(project('p', { tagIds: ['w', 's'] }))
    expect(await listProjects()).toEqual([project('p', { tagIds: ['w', 's'] })])

    await saveProject(project('p', { tagIds: ['s'] }))
    expect((await listProjects())[0]!.tagIds).toEqual(['s'])
    await saveProject(project('p', { tagIds: [] }))
    expect((await listProjects())[0]!.tagIds).toEqual([])
  })

  it.each<[string, unknown]>([
    ['a tag id that is not a string', [3]],
    ['the same tag twice', ['w', 'w']],
    ['no tag list', undefined],
  ])('rejects a project with %s', async (_, tagIds) => {
    await saveTag({ id: 'w', name: 'Work' })
    expect((await call('PUT', 'projects/p', { project: { ...project('p'), tagIds } })).status).toBe(400)
    expect(await listProjects()).toEqual([])
  })

  it('rejects a project with a tag that does not exist, saving nothing', async () => {
    expect(await saveProject(project('p', { tagIds: ['missing'] }))).toEqual({
      status: 400,
      body: { error: 'References a task or tag that does not exist' },
    })
    expect(await listProjects()).toEqual([])
  })

  it('removes a deleted tag from its projects, keeping their other tags', async () => {
    await saveTag({ id: 'w', name: 'Work' })
    await saveTag({ id: 's', name: 'School' })
    await saveProject(project('p', { tagIds: ['w', 's'] }))

    expect((await call('DELETE', 'tags/w')).status).toBe(204)

    expect((await listTags()).map((t) => t.id)).toEqual(['s'])
    expect(await listProjects()).toEqual([project('p', { tagIds: ['s'] })])
  })

  it("stores a task's tags in order, and leaves them out when it has none", async () => {
    await saveTag({ id: 'w', name: 'Work' })
    await saveTag({ id: 's', name: 'School' })
    await saveTask(task('t', { tagIds: ['s', 'w'] }))
    expect(await listTasks()).toEqual([task('t', { tagIds: ['s', 'w'] })])

    await saveTask(task('t', { tagIds: [] }))
    expect(await listTasks()).toEqual([task('t')])
    await saveTask(task('t', { tagIds: ['w'] }))
    await saveTask(task('t')) // a save without tagIds has none
    expect(await listTasks()).toEqual([task('t')])
  })

  it("patches a task's tags, with null clearing them", async () => {
    await saveTag({ id: 'w', name: 'Work' })
    await saveTask(task('t'))
    expect((await call('PATCH', 'tasks/t', { task: { tagIds: ['w'] } })).status).toBe(200)
    expect((await listTasks())[0]!.tagIds).toEqual(['w'])
    expect((await call('PATCH', 'tasks/t', { task: { tagIds: null } })).status).toBe(200)
    expect(await listTasks()).toEqual([task('t')])
  })

  it.each<[string, unknown]>([
    ['a tag id that is not a string', [3]],
    ['the same tag twice', ['w', 'w']],
    ['a tag list that is not a list', 'w'],
  ])('rejects a task with %s', async (_, tagIds) => {
    await saveTag({ id: 'w', name: 'Work' })
    expect((await call('PUT', 'tasks/t', { task: { ...task('t'), tagIds } })).status).toBe(400)
    expect(await listTasks()).toEqual([])
  })

  it('rejects a task with a tag that does not exist, saving nothing', async () => {
    expect(await saveTask(task('t', { tagIds: ['missing'] }))).toEqual({
      status: 400,
      body: { error: 'References a task or tag that does not exist' },
    })
    expect(await listTasks()).toEqual([])
  })

  it('removes a deleted tag from its tasks, keeping their other tags', async () => {
    await saveTag({ id: 'w', name: 'Work' })
    await saveTag({ id: 's', name: 'School' })
    await saveTask(task('a', { tagIds: ['w', 's'] }))
    await saveTask(task('b', { tagIds: ['w'] }))

    expect((await call('DELETE', 'tags/w')).status).toBe(204)

    expect(await listTasks()).toEqual([task('a', { tagIds: ['s'] }), task('b')])
  })

  it('refuses to delete the built-in Archive tag, but renames it', async () => {
    await saveTag({ id: 'archive', name: 'Archive' })
    expect(await call('DELETE', 'tags/archive')).toEqual({
      status: 400,
      body: { error: 'The Archive tag is built in and cannot be deleted' },
    })
    expect((await saveTag({ id: 'archive', name: 'Done' })).status).toBe(200)
    expect(await listTags()).toEqual([{ id: 'archive', name: 'Done', color: '#343ca6' }])
  })
})

describe('validation', () => {
  it.each<[string, Record<string, unknown>]>([
    ['an unknown priority', { priority: 'asap' }],
    ['a date in another format', { dueDate: '02/11/2026' }],
    ['a blank name', { name: '   ' }],
    ['a missing description', { description: undefined }],
    ['completed that is not a boolean', { completed: 'yes' }],
    ['relations that are not a list', { relations: 'b' }],
    ['a relation with an unknown type', { relations: [{ taskId: 'b', type: 'depends_on' }] }],
    ['the same task related twice', { relations: [{ taskId: 'b', type: 'blocks' }, { taskId: 'b', type: 'related_to' }] }],
    ['a relation to itself', { relations: [{ taskId: 'a', type: 'blocks' }] }],
    ['a name over 200 characters', { name: 'x'.repeat(201) }],
    ['a description over 10,000 characters', { description: 'x'.repeat(10_001) }],
    ['over 500 relations', { relations: Array.from({ length: 501 }, (_, i) => ({ taskId: `t${i}`, type: 'blocks' })) }],
  ])('rejects a task with %s', async (_, fields) => {
    await saveTask(task('b'))
    const response = await call('PUT', 'tasks/a', { task: { ...task('a'), ...fields } })
    expect(response.status).toBe(400)
    expect(response.body.error).toEqual(expect.any(String))
    expect((await listTasks()).map((t) => t.id)).toEqual(['b'])
  })

  it.each<[string, Record<string, unknown>]>([
    ['an unknown priority', { priority: 'top' }],
    ['a date in another format', { deliveryDate: '2027-1-18' }],
    ['taskIds that are not strings', { taskIds: [1] }],
    ['the same task twice', { taskIds: ['t', 't'] }],
    ['a link without a url', { links: [{ label: 'Repo' }] }],
    ['a javascript: link', { links: [{ label: 'Repo', url: 'javascript:alert(document.cookie)' }] }],
    ['a javascript: link hidden by case and whitespace', { links: [{ label: 'Repo', url: ' JavaScript:alert(1)' }] }],
    ['a data: link', { links: [{ label: 'Repo', url: 'data:text/html,<script>alert(1)</script>' }] }],
    ['a link that is not a full URL', { links: [{ label: 'Repo', url: 'example.com' }] }],
    ['a link url over 2,000 characters', { links: [{ label: 'Repo', url: `https://example.com/${'x'.repeat(2_000)}` }] }],
    ['a link label over 200 characters', { links: [{ label: 'x'.repeat(201), url: 'https://example.com' }] }],
  ])('rejects a project with %s', async (_, fields) => {
    await saveTask(task('t'))
    const response = await call('PUT', 'projects/p', { project: { ...project('p'), ...fields } })
    expect(response.status).toBe(400)
    expect(await listProjects()).toEqual([])
  })

  it.each<[string, unknown]>([
    ['is not JSON', 'not json'],
    ['is a JSON array', [{ task: task('a') }]],
    ['is null', 'null'],
    ['has an id that does not match the URL', { task: task('other') }],
    ['is larger than 100 KB', { task: task('a', { description: 'x'.repeat(100_001) }) }],
  ])('rejects a body that %s', async (_, body) => {
    expect((await call('PUT', 'tasks/a', body)).status).toBe(400)
    expect(await listTasks()).toEqual([])
  })

  it('accepts http, https and mailto links', async () => {
    const links = [
      { label: 'Web', url: 'http://example.com' },
      { label: 'Secure', url: 'https://example.com/a?b=c#d' },
      { label: 'Email', url: 'mailto:me@example.com' },
    ]
    expect((await saveProject(project('p', { links }))).status).toBe(200)
  })

  it.each<[string, string | undefined]>([
    ['as a form', 'application/x-www-form-urlencoded'],
    ['as plain text', 'text/plain'],
    ['with no type', undefined],
  ])('rejects a body sent %s', async (_, type) => {
    const response = await SELF.fetch('http://localhost/api/tasks/a', {
      method: 'PUT',
      headers: { Cookie: session, ...(type ? { 'Content-Type': type } : {}) },
      body: JSON.stringify({ task: task('a') }),
    })
    expect(response.status).toBe(400)
    expect(await listTasks()).toEqual([])
  })

  it('accepts JSON with a charset', async () => {
    const response = await SELF.fetch('http://localhost/api/tasks/a', {
      method: 'PUT',
      headers: { Cookie: session, 'Content-Type': 'application/json; charset=utf-8' },
      body: JSON.stringify({ task: task('a') }),
    })
    expect(response.status).toBe(200)
  })

  it.each([
    ['is not correctly encoded', 'tasks/%E0%A4%A'],
    ['is over 100 characters', `tasks/${'x'.repeat(101)}`],
  ])('answers 400 for an id that %s', async (_, path) => {
    expect((await call('DELETE', path)).status).toBe(400)
  })

  it('stores text that looks like SQL as it is, without running it', async () => {
    const name = "'); DROP TABLE tasks; --"
    await saveTask(task('a', { name, description: "' OR 1=1 --" }))
    await saveTask(task("b' OR '1'='1"))
    await call('DELETE', `tasks/${encodeURIComponent("x' OR '1'='1")}`)

    expect((await listTasks()).map((t) => [t.id, t.name])).toEqual([
      ['a', name],
      ["b' OR '1'='1", "Task b' OR '1'='1"],
    ])
  })

  it('rejects a relation to a task that does not exist', async () => {
    const response = await saveTask(task('a', { relations: [{ taskId: 'missing', type: 'blocks' }] }))
    expect(response).toEqual({ status: 400, body: { error: 'References a task or tag that does not exist' } })
  })

  it('rejects a project with a task that does not exist', async () => {
    const response = await saveProject(project('p', { taskIds: ['missing'] }))
    expect(response).toEqual({ status: 400, body: { error: 'References a task or tag that does not exist' } })
  })

  it('leaves the stored task untouched when an update fails part way', async () => {
    await saveTask(task('b'))
    const original = task('a', { name: 'Original', relations: [{ taskId: 'b', type: 'blocks' }] })
    await saveTask(original)

    // The task row is valid but the relation isn't, so the whole transaction rolls back
    await saveTask(task('a', { name: 'Changed', relations: [{ taskId: 'missing', type: 'blocks' }] }))

    expect((await listTasks()).find((t) => t.id === 'a')).toEqual(original)
  })

  it('leaves the stored project untouched when an update fails part way', async () => {
    await saveTask(task('t'))
    const original = project('p', { name: 'Original', taskIds: ['t'], links: [{ label: 'A', url: 'https://a' }] })
    await saveProject(original)

    await saveProject(project('p', { name: 'Changed', taskIds: ['t', 'missing'], links: [] }))

    expect(await listProjects()).toEqual([original])
  })
})

describe('deleting', () => {
  it('removes a deleted task from projects and from other tasks', async () => {
    await saveTask(task('gone'))
    await saveTask(task('kept', { relations: [{ taskId: 'gone', type: 'blocked_by' }] }))
    await saveProject(project('p', { taskIds: ['gone', 'kept'] }))

    expect((await call('DELETE', 'tasks/gone')).status).toBe(204)

    expect(await listTasks()).toEqual([task('kept')])
    expect((await listProjects())[0]!.taskIds).toEqual(['kept'])
  })

  it("removes a deleted project's task links and reference links, but keeps its tasks", async () => {
    await saveTask(task('t'))
    await saveProject(project('p', { taskIds: ['t'], links: [{ label: 'A', url: 'https://a' }] }))

    expect((await call('DELETE', 'projects/p')).status).toBe(204)

    expect(await listProjects()).toEqual([])
    expect(await listTasks()).toEqual([task('t')])
    expect(await count('project_tasks')).toBe(0)
    expect(await count('project_links')).toBe(0)
  })

  it('answers 204 for an id that does not exist', async () => {
    expect((await call('DELETE', 'tasks/missing')).status).toBe(204)
  })
})

describe('archiving completed projects', () => {
  // Project p has a completed task a and an open task b
  beforeEach(async () => {
    await saveTag({ id: 'archive', name: 'Archive' })
    await saveTask(task('a', { completed: true }))
    await saveTask(task('b'))
    await saveProject(project('p', { taskIds: ['a', 'b'] }))
  })

  it('archives a project when its last task is completed, in the reply and when listed', async () => {
    const done = task('b', { completed: true })
    const archived = project('p', { taskIds: ['a', 'b'], tagIds: ['archive'] })

    expect(await planTask({ task: done })).toEqual({ status: 200, body: { tasks: [done], projects: [archived] } })
    expect(await listProjects()).toEqual([archived])
    expect(await listTasks()).toEqual([task('a', { completed: true }), done])
  })

  it('leaves a project out of the archive once it is taken out by hand', async () => {
    await planTask({ task: task('b', { completed: true }) })
    const unarchived = project('p', { taskIds: ['a', 'b'] })
    expect(await planProject({ project: unarchived })).toEqual({ status: 200, body: { tasks: [], projects: [unarchived] } })

    // Saving one of its completed tasks again doesn't put it back
    expect((await planTask({ task: task('b', { name: 'Renamed', completed: true }) })).body.projects).toEqual([])
    expect(await listProjects()).toEqual([unarchived])
  })
})

describe('moving a task between projects', () => {
  // Task t is in p1; task u is in p1 and p2; p3 is empty
  beforeEach(async () => {
    await saveTask(task('t'))
    await saveTask(task('u'))
    await saveProject(project('p1', { taskIds: ['u', 't'] }))
    await saveProject(project('p2', { taskIds: ['u'] }))
    await saveProject(project('p3'))
  })

  const stored = async () => ({ tasks: await listTasks(), projects: await listProjects() })

  it("changes the other projects' task lists in the same save", async () => {
    const t = task('t', { name: 'Renamed' })
    const moved = [project('p1', { taskIds: ['u'] }), project('p2', { taskIds: ['u', 't'] }), project('p3', { taskIds: ['t'] })]

    expect(await planTask({ task: t, projectIds: ['p2', 'p3'] })).toEqual({ status: 200, body: { tasks: [t], projects: moved } })
    expect(await stored()).toEqual({ tasks: [t, task('u')], projects: moved })
  })

  it('rejects a project that does not exist, saving nothing', async () => {
    const before = await stored()
    expect(await planTask({ task: task('t', { name: 'Renamed' }), projectIds: ['p2', 'missing'] })).toEqual({
      status: 400,
      body: { error: 'Unknown project: missing' },
    })
    expect(await stored()).toEqual(before)
  })

  it.each<[string, Record<string, unknown>]>([
    ['projectIds that are not a list', { projectIds: 'p2' }],
    ['projectIds that are not strings', { projectIds: [2] }],
    ['the same project twice', { projectIds: ['p2', 'p2'] }],
    ['over 500 projectIds', { projectIds: Array.from({ length: 501 }, (_, i) => `p${i}`) }],
    ['deliveryDates that are a list', { deliveryDates: ['2026-12-10'] }],
    ['a delivery date in another format', { deliveryDates: { p2: '10/12/2026' } }],
    ['a delivery date for a project that does not exist', { deliveryDates: { missing: null } }],
    ['a task that is not valid', { task: { ...task('t'), priority: 'asap' } }],
    ['a task whose id does not match the URL', { task: task('other') }],
  ])('rejects a task save with %s, saving nothing', async (_, fields) => {
    const before = await stored()
    const response = await call('PUT', 'tasks/t', { task: task('t', { name: 'Renamed' }), ...fields })
    expect(response.status).toBe(400)
    expect(response.body.error).toEqual(expect.any(String))
    expect(await stored()).toEqual(before)
  })

  it.each<[string, Record<string, unknown>]>([
    ['dueDates that are a list', { dueDates: ['2026-12-10'] }],
    ['a due date in another format', { dueDates: { t: 'tomorrow' } }],
    ['a due date for a task that does not exist', { dueDates: { missing: null } }],
    ['a project that is not valid', { project: { ...project('p3'), taskIds: 't' } }],
  ])('rejects a project save with %s, saving nothing', async (_, fields) => {
    const before = await stored()
    expect((await call('PUT', 'projects/p3', { project: project('p3', { name: 'Renamed' }), ...fields })).status).toBe(400)
    expect(await stored()).toEqual(before)
  })
})

describe('due dates after a delivery date', () => {
  // Task t is due four days after project p's delivery date, and isn't in it yet
  const t = task('t', { name: 'Draft', dueDate: '2026-12-14' })
  const p = project('p', { name: 'Thesis', deliveryDate: '2026-12-10' })
  const clash = { taskId: 't', projectId: 'p', dueDate: '2026-12-14', deliveryDate: '2026-12-10' }

  beforeEach(async () => {
    await saveTask(t)
    await saveProject(p)
  })

  it('refuses to add the task to the project, naming the clash and saving nothing', async () => {
    expect(await planTask({ task: { ...t, name: 'Write report' }, projectIds: ['p'] })).toEqual({
      status: 409,
      body: { error: `"Write report" is due 2026-12-14, after "Thesis"'s delivery date (2026-12-10)`, clashes: [clash] },
    })
    expect(await listTasks()).toEqual([t])
    expect(await listProjects()).toEqual([p])
  })

  it('refuses to add the task from the project side too', async () => {
    expect(await planProject({ project: { ...p, name: 'Final thesis', taskIds: ['t'] } })).toEqual({
      status: 409,
      body: { error: `"Draft" is due 2026-12-14, after "Final thesis"'s delivery date (2026-12-10)`, clashes: [clash] },
    })
    expect(await listProjects()).toEqual([p])
  })

  it('saves both when a task save moves the delivery date as well', async () => {
    const moved = { ...p, deliveryDate: '2026-12-14', taskIds: ['t'] }
    expect(await planTask({ task: t, projectIds: ['p'], deliveryDates: { p: '2026-12-14' } })).toEqual({
      status: 200,
      body: { tasks: [t], projects: [moved] },
    })
    expect(await listTasks()).toEqual([t])
    expect(await listProjects()).toEqual([moved])
  })

  it('saves both when a project save moves the due date as well', async () => {
    const withTask = { ...p, taskIds: ['t'] }
    const earlier = { ...t, dueDate: '2026-12-10' }
    expect(await planProject({ project: withTask, dueDates: { t: '2026-12-10' } })).toEqual({
      status: 200,
      body: { tasks: [earlier], projects: [withTask] },
    })
    expect(await listTasks()).toEqual([earlier])
    expect(await listProjects()).toEqual([withTask])
  })
})

describe('importing tasks into a project', () => {
  const importTasks = (projectId: string, tasks: unknown) => call('POST', `projects/${projectId}/import`, { tasks })
  const existing = task('a', { name: 'Draft', relations: [{ taskId: 'b', type: 'blocks' }] })

  beforeEach(async () => {
    await saveTask(task('b'))
    await saveTask(existing)
    await saveProject(project('p', { name: 'Thesis', deliveryDate: '2026-12-10', taskIds: ['a'] }))
  })

  it('updates the tasks it names, creates the rest and adds those to the end of the project', async () => {
    const updated = { ...existing, name: 'Final draft', completed: true }
    const created = task('c', { name: 'Print', dueDate: '2026-12-01' })
    const withTasks = project('p', { name: 'Thesis', deliveryDate: '2026-12-10', taskIds: ['a', 'c'] })

    expect(await importTasks('p', [updated, created])).toEqual({
      status: 200,
      body: { tasks: [updated, created], projects: [withTasks] },
    })
    expect(await listTasks()).toEqual([task('b'), updated, created])
    expect(await listProjects()).toEqual([withTasks])
  })

  it('adds a task from elsewhere to the project as well', async () => {
    expect((await importTasks('p', [task('b')])).status).toBe(200)
    expect((await listProjects())[0]!.taskIds).toEqual(['a', 'b'])
  })

  it('refuses the whole import when one task clashes, naming it', async () => {
    const response = await importTasks('p', [task('c', { name: 'Fine' }), task('d', { name: 'Too late', dueDate: '2026-12-14' })])
    expect(response).toEqual({
      status: 409,
      body: {
        error: `"Too late" is due 2026-12-14, after "Thesis"'s delivery date (2026-12-10)`,
        clashes: [{ taskId: 'd', projectId: 'p', dueDate: '2026-12-14', deliveryDate: '2026-12-10' }],
      },
    })
    expect(await listTasks()).toEqual([task('b'), existing])
  })

  it.each([
    ['a body without tasks', {}, 'Body must be { tasks }'],
    ['tasks that are not a list', { tasks: {} }, 'tasks must be a list of at most 500 tasks'],
    ['a task without an id', { tasks: [{ ...task('c'), id: undefined }] }, 'tasks[0]: id must be a string of at most 100 characters'],
    ['an invalid task, by its place', { tasks: [task('c'), task('d', { name: '' })] }, 'tasks[1]: name must be a non-empty string'],
    ['the same task twice', { tasks: [task('c'), task('c')] }, 'tasks must not list a task twice'],
  ])('refuses %s, saving nothing', async (_, body, error) => {
    expect(await call('POST', 'projects/p/import', body)).toEqual({ status: 400, body: { error } })
    expect(await listTasks()).toEqual([task('b'), existing])
  })

  it('refuses an unknown project', async () => {
    expect(await importTasks('missing', [task('c')])).toEqual({ status: 400, body: { error: 'Unknown project: missing' } })
    expect(await count('tasks')).toBe(2)
  })

  it('refuses an import that would take the project past 500 tasks', async () => {
    const many = Array.from({ length: 500 }, (_, i) => task(`n${i}`))
    expect(await importTasks('p', many)).toEqual({
      status: 400,
      body: { error: 'A project can have at most 500 tasks; this import would give it 501' },
    })
  })

  it('answers 405 for anything but POST, and 404 for other actions', async () => {
    expect((await call('GET', 'projects/p/import')).status).toBe(405)
    expect((await call('POST', 'projects/p/export', { tasks: [] })).status).toBe(404)
    expect((await call('POST', 'tasks/a/import', { tasks: [] })).status).toBe(404)
  })

  it('logs what it changed', async () => {
    await importTasks('p', [task('c')])
    const events: LoggedEvent[] = (await call('GET', 'events?projectId=p')).body
    expect(events.map((e) => [e.kind, e.taskId])).toContainEqual(['task_added_to_project', 'c'])
  })

  // Import tasks (src/types/roadmapPlan.ts): relations point at tasks earlier in the same batch,
  // or at a task already in the project, which D1's foreign keys allow row by row
  describe('from a roadmap', () => {
    const roadmap = parseRoadmap('## v1\n**Scope**\n- Draft\n- Outline\n**Done when**\n- Reviewed\n## v2\n**Scope**\n- Print\n')

    const roadmapTasks = () => {
      let n = 0
      return planTasks(roadmap, planRows(roadmap, [existing]), {}, () => `r${++n}`)
    }

    it('saves every task and its relations in one batch, relating them to the duplicate already there', async () => {
      const tasks = roadmapTasks()
      // "Draft" is already in the project, so the gate is blocked by it rather than by a copy
      expect(tasks.map((t) => [t.id, t.name, t.relations])).toEqual([
        ['r1', 'v1 · Outline', []],
        ['r2', 'v1: done when', [{ taskId: 'a', type: 'blocked_by' }, { taskId: 'r1', type: 'blocked_by' }]],
        ['r3', 'v2 · Print', [{ taskId: 'r2', type: 'blocked_by' }]],
      ])
      expect((await importTasks('p', tasks)).status).toBe(200)
      expect(await listTasks()).toEqual([task('b'), existing, ...tasks])
      expect((await listProjects())[0]!.taskIds).toEqual(['a', 'r1', 'r2', 'r3'])
    })

    it('saves none of them when one is refused', async () => {
      const tasks = roadmapTasks()
      tasks[2] = { ...tasks[2]!, dueDate: '2026-12-14' }
      expect((await importTasks('p', tasks)).status).toBe(409)
      expect(await listTasks()).toEqual([task('b'), existing])
    })
  })
})

// Import tasks in the project form: the tasks are saved with the project, in one batch
describe('saving a project with new tasks', () => {
  const first = task('n1', { name: 'v1 · Outline', dueDate: '2026-12-08', startDate: '2026-12-07' })
  const gate = task('n2', { name: 'v1: done when', dueDate: '2026-12-09', relations: [{ taskId: 'n1', type: 'blocked_by' }] })
  const withTasks = project('p', { name: 'Thesis', deliveryDate: '2026-12-10', taskIds: ['n1', 'n2'] })

  it('creates the project and its tasks together', async () => {
    expect(await planProject({ project: withTasks, newTasks: [first, gate] })).toEqual({
      status: 200,
      body: { tasks: [first, gate], projects: [withTasks] },
    })
    expect(await listTasks()).toEqual([first, gate])
    expect(await listProjects()).toEqual([withTasks])
  })

  it('adds them to a project that exists, beside its own tasks', async () => {
    await saveTask(task('a'))
    await saveProject(project('p', { name: 'Thesis', deliveryDate: '2026-12-10', taskIds: ['a'] }))
    const edited = { ...withTasks, taskIds: ['a', 'n1', 'n2'] }
    expect((await planProject({ project: edited, newTasks: [first, gate] })).status).toBe(200)
    expect((await listProjects())[0]!.taskIds).toEqual(['a', 'n1', 'n2'])
  })

  it('saves neither the project nor any task when one clashes', async () => {
    const late = { ...gate, dueDate: '2026-12-14' }
    const response = await planProject({ project: withTasks, newTasks: [first, late] })
    expect(response.status).toBe(409)
    expect(response.body.clashes).toEqual([{ taskId: 'n2', projectId: 'p', dueDate: '2026-12-14', deliveryDate: '2026-12-10' }])
    expect(await listTasks()).toEqual([])
    expect(await listProjects()).toEqual([])
  })

  it.each([
    ['a task the project does not list', { project: { ...withTasks, taskIds: ['n1'] }, newTasks: [first, gate] }, "newTasks must all be listed in the project's taskIds"],
    ['an invalid task, by its place', { project: withTasks, newTasks: [first, { ...gate, name: '' }] }, 'newTasks[1]: name must be a non-empty string'],
    ['the same task twice', { project: withTasks, newTasks: [first, first] }, 'newTasks must not list a task twice'],
    ['a list that is not one', { project: withTasks, newTasks: {} }, 'newTasks must be a list of at most 500 tasks'],
  ])('refuses %s, saving nothing', async (_, body, error) => {
    expect(await call('PUT', 'projects/p', body)).toEqual({ status: 400, body: { error } })
    expect(await listProjects()).toEqual([])
  })

  it('refuses a task that already exists, so a project save never changes one', async () => {
    await saveTask(task('n1'))
    expect(await planProject({ project: withTasks, newTasks: [first, gate] })).toEqual({
      status: 400,
      body: { error: 'newTasks must be tasks that do not exist yet' },
    })
    expect(await listTasks()).toEqual([task('n1')])
  })
})

describe('bare bodies', () => {
  it('refuses a bare task, saving nothing', async () => {
    expect(await call('PUT', 'tasks/t', task('t'))).toEqual({
      status: 400,
      body: { error: 'Body must be { task, projectIds?, deliveryDates? }' },
    })
    expect(await listTasks()).toEqual([])
  })

  it('refuses a bare project, saving nothing', async () => {
    expect(await call('PUT', 'projects/p', project('p'))).toEqual({
      status: 400,
      body: { error: 'Body must be { project, dueDates?, newTasks? }' },
    })
    expect(await listProjects()).toEqual([])
  })
})

describe('separate accounts', () => {
  // Another account, which signed up after this test's own and kept its starting tags
  const other = async () => {
    const cookie = await helpers.signUp('other@example.com')
    return (method: string, path: string, body?: unknown) => helpers.call(method, path, body, cookie)
  }

  it("doesn't show one account's projects, tasks or tags to another", async () => {
    await saveTask(task('t'))
    await saveTag({ id: 'w', name: 'Mine' })
    await saveProject(project('p', { taskIds: ['t'], tagIds: ['w'] }))
    const as = await other()

    expect((await as('GET', 'projects')).body).toEqual([])
    expect((await as('GET', 'tasks')).body).toEqual([])
    expect((await as('GET', 'tags')).body.map((t: Tag) => t.name)).toEqual(['Archive', 'Personal', 'School', 'Work'])
  })

  it("keeps each account's ids apart, so saving with the same id doesn't overwrite another's", async () => {
    await saveTask(task('t', { name: 'Mine' }))
    const as = await other()
    expect((await as('PUT', 'tasks/t', { task: task('t', { name: 'Theirs' }) })).status).toBe(200)

    expect((await listTasks()).map((t) => t.name)).toEqual(['Mine'])
    expect((await as('GET', 'tasks')).body.map((t: Task) => t.name)).toEqual(['Theirs'])
  })

  it("doesn't let one account delete another's rows", async () => {
    await saveTask(task('t'))
    await saveProject(project('p'))
    const as = await other()
    await as('DELETE', 'tasks/t')
    await as('DELETE', 'projects/p')

    expect(await listTasks()).toEqual([task('t')])
    expect(await listProjects()).toEqual([project('p')])
  })

  it("doesn't let one account refer to another's tasks or tags", async () => {
    await saveTask(task('t'))
    await saveTag({ id: 'mine', name: 'Mine' })
    const as = await other()

    expect((await as('PUT', 'projects/p', { project: project('p', { taskIds: ['t'] }) })).status).toBe(400)
    expect((await as('PUT', 'projects/p', { project: project('p', { tagIds: ['mine'] }) })).status).toBe(400)
    expect((await as('PUT', 'tasks/u', { task: task('u', { relations: [{ taskId: 't', type: 'blocks' }] }) })).status).toBe(400)
  })

  it('lets two accounts have tags with the same name', async () => {
    await saveTag({ id: 'w', name: 'Work' })
    expect((await (await other())('GET', 'tags')).body).toContainEqual({ id: 'work', name: 'Work', color: '#343ca6' })
  })
})

describe('schema constraints', () => {
  // These go straight to D1, to check the database protects itself even without the Worker. Users
  // u1 and u2 each have task t, and u1 also has task u, project p and tag w.
  beforeEach(async () => {
    await env.DB.batch([
      env.DB.prepare("INSERT INTO users (id, email) VALUES ('u1', 'u1@example.com'), ('u2', 'u2@example.com')"),
      env.DB.prepare("INSERT INTO tasks (user_id, id, name) VALUES ('u1', 't', 'T'), ('u1', 'u', 'U'), ('u2', 't', 'T')"),
      env.DB.prepare("INSERT INTO projects (user_id, id, name) VALUES ('u1', 'p', 'P')"),
      env.DB.prepare("INSERT INTO tags (user_id, id, name) VALUES ('u1', 'w', 'Work')"),
    ])
  })

  it.each([
    ["a task priority outside the allowed list", "INSERT INTO tasks (user_id, id, name, priority) VALUES ('u1', 'a', 'A', 'asap')"],
    ['completed other than 0 or 1', "INSERT INTO tasks (user_id, id, name, completed) VALUES ('u1', 'a', 'A', 2)"],
    ['a task without a name', "INSERT INTO tasks (user_id, id) VALUES ('u1', 'a')"],
    ['a task without a user', "INSERT INTO tasks (id, name) VALUES ('a', 'A')"],
    ['a task for a missing user', "INSERT INTO tasks (user_id, id, name) VALUES ('missing', 'a', 'A')"],
    ['a project priority outside the allowed list', "INSERT INTO projects (user_id, id, name, priority) VALUES ('u1', 'q', 'Q', 'asap')"],
    ['a project_tasks row for a missing project', "INSERT INTO project_tasks (user_id, project_id, task_id, position) VALUES ('u1', 'missing', 't', 0)"],
    ['a project_tasks row for a missing task', "INSERT INTO project_tasks (user_id, project_id, task_id, position) VALUES ('u1', 'p', 'missing', 0)"],
    ["a project_tasks row for another user's project", "INSERT INTO project_tasks (user_id, project_id, task_id, position) VALUES ('u2', 'p', 't', 0)"],
    ["a project_tasks row for another user's task", "INSERT INTO project_tasks (user_id, project_id, task_id, position) VALUES ('u1', 'p', 'v', 0)"],
    ['a link for a missing project', "INSERT INTO project_links (user_id, project_id, position, label, url) VALUES ('u1', 'missing', 0, 'A', 'https://a')"],
    ['a relation type outside the allowed list', "INSERT INTO task_relations (user_id, task_id, related_task_id, type, position) VALUES ('u1', 't', 'u', 'depends_on', 0)"],
    ['a task related to itself', "INSERT INTO task_relations (user_id, task_id, related_task_id, type, position) VALUES ('u1', 't', 't', 'blocks', 0)"],
    ["a relation to another user's task", "INSERT INTO task_relations (user_id, task_id, related_task_id, type, position) VALUES ('u2', 't', 'u', 'blocks', 0)"],
    ['a project_tags row for a missing tag', "INSERT INTO project_tags (user_id, project_id, tag_id, position) VALUES ('u1', 'p', 'missing', 0)"],
    ['a project_tags row for a missing project', "INSERT INTO project_tags (user_id, project_id, tag_id, position) VALUES ('u1', 'missing', 'w', 0)"],
    ['a tag name that differs only in case', "INSERT INTO tags (user_id, id, name) VALUES ('u1', 'w2', 'WORK')"],
    ['a tag without a name', "INSERT INTO tags (user_id, id) VALUES ('u1', 'x')"],
    ['a second account with the same email, ignoring case', "INSERT INTO users (id, email) VALUES ('u3', 'U1@example.com')"],
  ])('rejects %s', async (_, sql) => {
    await expect(env.DB.prepare(sql).run()).rejects.toThrow(/constraint/i)
  })

  it('lets different users use the same ids and tag names', async () => {
    await env.DB.batch([
      env.DB.prepare("INSERT INTO projects (user_id, id, name) VALUES ('u2', 'p', 'P')"),
      env.DB.prepare("INSERT INTO tags (user_id, id, name) VALUES ('u2', 'w', 'Work')"),
      env.DB.prepare("INSERT INTO project_tags (user_id, project_id, tag_id, position) VALUES ('u2', 'p', 'w', 0)"),
    ])
    expect(await count('projects')).toBe(2)
  })

  it("deletes a user's rows along with the user, and only theirs", async () => {
    await env.DB.prepare("INSERT INTO project_tasks (user_id, project_id, task_id, position) VALUES ('u1', 'p', 't', 0)").run()
    await env.DB.prepare("DELETE FROM users WHERE id = 'u1'").run()
    expect(await count('projects')).toBe(0)
    expect(await count('project_tasks')).toBe(0)
    expect((await env.DB.prepare('SELECT user_id, id FROM tasks').all()).results).toEqual([{ user_id: 'u2', id: 't' }])
  })

  it('fills in defaults for optional columns', async () => {
    await env.DB.prepare("INSERT INTO tasks (user_id, id, name) VALUES ('u1', 'a', 'A')").run()
    const row = await env.DB.prepare("SELECT * FROM tasks WHERE id = 'a'").first<Record<string, unknown>>()
    expect(row).toMatchObject({ description: '', due_date: null, priority: 'medium', completed: 0 })
    expect(row!.created_at).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/)
  })
})

describe('change tracking', () => {
  const listEvents = async (query = ''): Promise<LoggedEvent[]> => {
    const { status, body } = await call('GET', `events${query}`)
    expect(status).toBe(200)
    return body
  }
  // [kind, taskId, projectId], enough to tell events apart
  const kinds = (events: LoggedEvent[]) => events.map((e) => [e.kind, e.taskId, e.projectId])

  it('logs what each save changed, oldest first, with when it happened', async () => {
    await saveTask(task('t', { dueDate: '2026-11-01' }))
    await saveProject(project('p', { taskIds: ['t'], deliveryDate: '2026-12-01' }))
    await saveTask(task('t', { dueDate: '2026-11-08' }))

    const events = await listEvents()
    expect(kinds(events)).toEqual([
      ['task_created', 't', null],
      ['project_created', null, 'p'],
      ['task_added_to_project', 't', 'p'],
      ['due_date_changed', 't', 'p'],
    ])
    expect(events[3]).toMatchObject({
      oldValue: '2026-11-01',
      newValue: '2026-11-08',
      deliveryDateAtTime: '2026-12-01',
      source: 'app',
      taskSource: 'app',
    })
    expect(events.map((e) => e.id)).toEqual([...events.map((e) => e.id)].sort((a, b) => a - b))
    expect(events[0]!.at).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/)
    // One save's events are logged at the same moment
    expect(events[1]!.at).toBe(events[2]!.at)
  })

  it('logs nothing for a save that changes nothing', async () => {
    await saveTask(task('t'))
    await saveTask(task('t', { name: 'Renamed' }))
    expect(kinds(await listEvents())).toEqual([['task_created', 't', null]])
  })

  it('logs nothing for a save refused for a clash', async () => {
    await saveTask(task('t', { dueDate: '2026-12-20' }))
    await saveProject(project('p', { deliveryDate: '2026-12-01' }))

    expect((await planTask({ task: task('t', { dueDate: '2026-12-20' }), projectIds: ['p'] })).status).toBe(409)

    expect(kinds(await listEvents())).toEqual([
      ['task_created', 't', null],
      ['project_created', null, 'p'],
    ])
  })

  it('logs in the same transaction as the save, so a save that fails part way logs nothing', async () => {
    await saveProject(project('p'))

    // The events are planned, but the relation fails in the batch, so they roll back with the task
    const response = await planTask({ task: task('t', { relations: [{ taskId: 'missing', type: 'blocks' }] }), projectIds: ['p'] })
    expect(response.status).toBe(400)

    expect(await listTasks()).toEqual([])
    expect(kinds(await listEvents())).toEqual([['project_created', null, 'p']])
  })

  it('keeps the events of a deleted task, and logs its deletion and removal from its projects', async () => {
    await saveTask(task('t'))
    await saveProject(project('p', { taskIds: ['t'], deliveryDate: '2026-12-01' }))
    await saveProject(project('q', { taskIds: ['t'] }))

    expect((await call('DELETE', 'tasks/t')).status).toBe(204)

    const events = await listEvents()
    expect(kinds(events)).toEqual([
      ['task_created', 't', null],
      ['project_created', null, 'p'],
      ['task_added_to_project', 't', 'p'],
      ['project_created', null, 'q'],
      ['task_added_to_project', 't', 'q'],
      ['task_deleted', 't', 'p'],
      ['task_deleted', 't', 'q'],
      ['task_removed_from_project', 't', 'p'],
      ['task_removed_from_project', 't', 'q'],
    ])
    expect(events.at(-2)).toMatchObject({ deliveryDateAtTime: '2026-12-01' })
  })

  it('keeps the events of a deleted project, and logs its deletion and the removal of its tasks', async () => {
    await saveTask(task('t'))
    await saveProject(project('p', { taskIds: ['t'] }))

    expect((await call('DELETE', 'projects/p')).status).toBe(204)

    expect(kinds(await listEvents())).toEqual([
      ['task_created', 't', null],
      ['project_created', null, 'p'],
      ['task_added_to_project', 't', 'p'],
      ['project_deleted', null, 'p'],
      ['task_removed_from_project', 't', 'p'],
    ])
  })

  it('logs nothing when deleting something that does not exist', async () => {
    await call('DELETE', 'tasks/missing')
    await call('DELETE', 'projects/missing')
    expect(await listEvents()).toEqual([])
  })

  it('narrows the list to one project, and to events at or after `since`', async () => {
    await saveTask(task('t'))
    await saveProject(project('p', { taskIds: ['t'] }))
    await saveProject(project('q'))
    const all = await listEvents()

    expect(kinds(await listEvents('?projectId=p'))).toEqual([
      ['project_created', null, 'p'],
      ['task_added_to_project', 't', 'p'],
    ])
    expect(await listEvents(`?since=${encodeURIComponent(all.at(-1)!.at)}`)).toEqual(all.filter((e) => e.at === all.at(-1)!.at))
    expect(await listEvents(`?since=${all[0]!.at.slice(0, 10)}&projectId=`)).toEqual(all)
    expect(await listEvents('?since=2999-01-01')).toEqual([])
  })

  it.each([['?since=yesterday'], ['?since=2026-10-25T15:08:26+08:00'], [`?projectId=${'x'.repeat(101)}`]])(
    'rejects %s',
    async (query) => {
      expect((await call('GET', `events${query}`)).status).toBe(400)
    },
  )

  it('is read only, and needs a signed-in user', async () => {
    expect((await call('POST', 'events', {})).status).toBe(405)
    expect((await call('GET', 'events/1')).status).toBe(404)
    expect((await helpers.call('GET', 'events')).status).toBe(401)
  })

  it("doesn't show one account's events to another, or let it log to them", async () => {
    await saveTask(task('t'))
    await saveProject(project('p', { taskIds: ['t'] }))
    const other = await helpers.signUp('other@example.com')
    await helpers.call('PUT', 'tasks/t', { task: task('t', { completed: true }) }, other)
    await helpers.call('DELETE', 'projects/p', undefined, other)

    expect((await helpers.call('GET', 'events?projectId=p', undefined, other)).body).toEqual([])
    expect(kinds((await helpers.call('GET', 'events', undefined, other)).body)).toEqual([
      ['task_created', 't', null],
      ['task_completed', 't', null],
    ])
    expect(kinds(await listEvents())).toEqual([
      ['task_created', 't', null],
      ['project_created', null, 'p'],
      ['task_added_to_project', 't', 'p'],
    ])
  })

  it("deletes a user's events with the user", async () => {
    await saveTask(task('t'))
    await env.DB.prepare('DELETE FROM users').run()
    expect(await count('task_events')).toBe(0)
  })
})
