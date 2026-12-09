// Import tasks as the app shows it: the dashboard over a fake API, on a project's page (Confirm
// saves straight away) and in the project form (the tasks are saved with the project). Today is
// pinned to Monday 7 December 2026, so the dates are the same every run.
import { afterEach, beforeEach, describe, it, expect, vi } from 'vitest'
import { flushPromises, mount, type DOMWrapper, type VueWrapper } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import Dashboard from '../components/dashboard.vue'
import { useProjectList } from '../stores/projectList'
import { useTaskList } from '../stores/taskList'
import { createEmptyProject, type Project } from '../types/project'
import type { SuggestItem } from '../types/roadmapSuggest'
import { createEmptyTask, type Task } from '../types/task'
import { fakeApi } from './fakeApi'
import { button, routerAt } from './helpers'

const ROADMAP = `# Thesis plan

## Rules
- Spend under $50 on printing

## v1 — Start
**Scope**
- Outline
- Draft chapters
**Done when**
- Supervisor has read it

## v2 — Finish
**Scope**
- Write report
- Print
**Done when:** Submitted
`

const existing: Task = { ...createEmptyTask(), id: 't1', name: 'Write report' }
const thesis: Project = { ...createEmptyProject(), id: 'p', name: 'Thesis', deliveryDate: '2026-12-18', taskIds: ['t1'] }

// Outline 1 h, Draft chapters 5 h with a split, Print half an hour
function answer(items: SuggestItem[]) {
  const byTitle: Record<string, { effortMinutes: number; split: { title: string; effortMinutes: number }[] | null }> = {
    Outline: { effortMinutes: 60, split: null },
    'Draft chapters': { effortMinutes: 300, split: [{ title: 'Chapter one', effortMinutes: 120 }, { title: 'Chapter two', effortMinutes: 180 }] },
    Print: { effortMinutes: 30, split: null },
  }
  return {
    suggestions: items.flatMap((item, index) => (byTitle[item.title] ? [{ index, ...byTitle[item.title]! }] : [])),
    complete: true,
  }
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: new Date(2026, 11, 7, 9) })
})

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  document.body.innerHTML = ''
})

async function mountAt(path: string, projects: Project[] = [thesis]) {
  const api = fakeApi({ tasks: [existing], projects })
  api.suggest = answer
  setActivePinia(createPinia())
  const wrapper = mount(Dashboard, { global: { plugins: [createPinia(), await routerAt(path)] }, attachTo: document.body })
  await flushPromises()
  api.requests.length = 0
  api.actions.length = 0
  return { api, wrapper }
}

const dialog = (wrapper: VueWrapper) => wrapper.find('.roadmap-dialog')
const inDialog = (wrapper: VueWrapper, text: string) => {
  const found = dialog(wrapper).findAll('button').find((b) => b.text() === text)
  if (!found) throw new Error(`No button "${text}" in the dialog:\n${dialog(wrapper).html()}`)
  return found
}
const row = (wrapper: VueWrapper, key: string) => wrapper.find(`.task-row[data-key="${key}"]`)
const cell = (r: DOMWrapper<Element>, label: string) => r.find(`td[data-label="${label}"]`).text()
const titles = (wrapper: VueWrapper) =>
  wrapper.findAll('.task-row').map((r) => {
    const input = r.find<HTMLInputElement>('.title input')
    return input.exists() ? input.element.value : r.find('.title span').text()
  })

async function review(wrapper: VueWrapper, text = ROADMAP) {
  await button(wrapper, 'Import tasks').trigger('click')
  await flushPromises()
  await wrapper.find('#roadmap-text').setValue(text)
  await inDialog(wrapper, 'Review tasks').trigger('click')
  await flushPromises()
}

describe("Import tasks on a project's page", () => {
  it('sits at the bottom of the task list', async () => {
    const { wrapper } = await mountAt('/projects/p')
    const tasksSection = wrapper.findAll('.columns section')[0]!
    expect(tasksSection.find('.roadmap-import button').text()).toBe('Import tasks')
    expect(wrapper.find('.page-header').text()).toContain('Import project')
  })

  it('lists the tasks each phase makes, its gate last, skipping Rules and the tasks already there', async () => {
    const { wrapper } = await mountAt('/projects/p')
    await review(wrapper)
    expect(titles(wrapper)).toEqual(['Outline', 'Draft chapters', 'v1: done when', 'Write report', 'Print', 'v2: done when'])
    const duplicate = row(wrapper, '1.0')
    expect(duplicate.find<HTMLInputElement>('input[type="checkbox"]').element.checked).toBe(false)
    expect(duplicate.find('input[type="checkbox"]').attributes('disabled')).toBeDefined()
    expect(cell(duplicate, 'Status')).toBe('already exists — skipped')
    expect(wrapper.find('.summary').text()).toBe('3 tasks selected, 2 gates, 1 duplicate skipped, 7.5 h in all.')
  })

  it('asks for suggestions with only the titles and descriptions of the tasks it would create', async () => {
    const { api, wrapper } = await mountAt('/projects/p')
    await review(wrapper)
    expect(api.suggested).toEqual([
      [
        { title: 'Outline', description: '' },
        { title: 'Draft chapters', description: '' },
        { title: 'Print', description: '' },
      ],
    ])
    const outline = row(wrapper, '0.0')
    expect(outline.find<HTMLInputElement>('.effort input').element.value).toBe('1')
    expect(outline.find('.effort input').classes()).toContain('suggested')
    expect(outline.find('.ai').text()).toContain('AI')
    expect(cell(outline, 'Status')).toBe('AI suggestion')

    await outline.find('.ai button').trigger('click')
    expect(row(wrapper, '0.0').find('.effort input').classes()).not.toContain('suggested')
    expect(row(wrapper, '0.0').find('.ai').exists()).toBe(false)
  })

  it('dates the tasks from today to the delivery date, phase by phase, and shows who blocks whom', async () => {
    const { wrapper } = await mountAt('/projects/p')
    await review(wrapper)
    expect(wrapper.find('.dates').text()).toBe('Dates run from today (2026-12-07) to the delivery date (2026-12-18), over working days.')
    const outline = row(wrapper, '0.0')
    // v1 has 6.5 h of the 7.5, so eight of the ten working days
    expect([cell(outline, 'Start'), cell(outline, 'Due')]).toEqual(['2026-12-07', '2026-12-16'])
    expect(cell(row(wrapper, '0.gate'), 'Due')).toBe('2026-12-17')
    expect(cell(row(wrapper, '0.gate'), 'Blocked by')).toBe('v1 · Outline, v1 · Draft chapters')
    expect(cell(row(wrapper, '1.1'), 'Blocked by')).toBe('v1: done when')
    expect(cell(row(wrapper, '1.gate'), 'Blocked by')).toBe('Write report, v2 · Print')
  })

  it('works the dates out again when a phase is made sequential or an estimate changes', async () => {
    const { wrapper } = await mountAt('/projects/p')
    await review(wrapper)
    const dueOf = (key: string) => cell(row(wrapper, key), 'Due')
    const before = [dueOf('0.0'), dueOf('0.1')]
    await wrapper.find('tbody[data-phase="v1"] select.mode').setValue('sequential')
    expect([dueOf('0.0'), dueOf('0.1')]).not.toEqual(before)
    expect(dueOf('0.0') < dueOf('0.1')).toBe(true)

    await row(wrapper, '1.1').find('.effort input').setValue('100')
    await row(wrapper, '1.1').find('.effort input').trigger('change')
    expect(wrapper.find('.summary').text()).toContain('107 h in all')
    expect(wrapper.find('.capacity').text()).toContain("It doesn't count your other projects")
  })

  it('offers a split, which takes the row’s place, or can be rejected', async () => {
    const { wrapper } = await mountAt('/projects/p')
    await review(wrapper)
    expect(wrapper.find('.split-row').text()).toContain('Chapter one (2 h)')
    await wrapper.find('.split-row').findAll('button').find((b) => b.text() === 'Accept split')!.trigger('click')
    expect(titles(wrapper)).toEqual(['Outline', 'Chapter one', 'Chapter two', 'v1: done when', 'Write report', 'Print', 'v2: done when'])
    expect(cell(row(wrapper, '0.gate'), 'Blocked by')).toBe('v1 · Outline, v1 · Chapter one, v1 · Chapter two')
    expect(wrapper.find('.split-row').exists()).toBe(false)
  })

  it('leaves out unticked rows, says when a gate no longer holds up the next phase, and needs something ticked', async () => {
    const { wrapper } = await mountAt('/projects/p')
    await review(wrapper)
    await row(wrapper, '0.gate').find('input[type="checkbox"]').setValue(false)
    expect(row(wrapper, '0.gate').find('.note').text()).toBe("Unticked: the next phase won't wait for this one.")
    expect(cell(row(wrapper, '1.1'), 'Blocked by')).toBe('')
    expect(wrapper.find('.summary').text()).toContain('1 gate,')

    await wrapper.find('tbody[data-phase="v2"] .phase-head input').setValue(false)
    expect(cell(row(wrapper, '1.1'), 'Due')).toBe('')

    // Partly ticked, so ticking it ticks everything, and again unticks everything
    await wrapper.find('.tick-all input').setValue(true)
    expect(wrapper.find('.summary').text()).toContain('3 tasks selected, 2 gates')
    await wrapper.find('.tick-all input').setValue(false)
    expect(wrapper.find('.summary').text()).toContain('0 tasks selected, 0 gates')
    expect(inDialog(wrapper, 'Confirm').attributes('disabled')).toBeDefined()
    await wrapper.find('.tick-all input').setValue(true)
    expect(inDialog(wrapper, 'Confirm').attributes('disabled')).toBeUndefined()
  })

  it('saves every ticked task with its relations in one request, counted as roadmap_import', async () => {
    const { api, wrapper } = await mountAt('/projects/p')
    await review(wrapper)
    api.requests.length = 0
    await inDialog(wrapper, 'Confirm').trigger('click')
    await flushPromises()

    expect(api.requests).toEqual(['POST /api/projects/p/import'])
    expect(api.actions).toEqual(['POST /api/projects/p/import roadmap_import'])
    expect(dialog(wrapper).find('.done').text()).toBe('Added 5 tasks to Thesis.')
    const added = useTaskList().tasks.filter((t) => t.id !== 't1')
    expect(added.map((t) => [t.name, t.effortMinutes, t.startDate, t.dueDate])).toEqual([
      ['v1 · Outline', 60, '2026-12-07', '2026-12-16'],
      ['v1 · Draft chapters', 300, '2026-12-07', '2026-12-16'],
      ['v1: done when', 30, undefined, '2026-12-17'],
      // v2 has only the last day, so its work and gate share it
      ['v2 · Print', 30, '2026-12-18', '2026-12-18'],
      ['v2: done when', 30, undefined, '2026-12-18'],
    ])
    const gate1 = added[2]!
    expect(gate1.description).toBe('- Supervisor has read it')
    expect(added[4]!.relations).toEqual([
      { taskId: 't1', type: 'blocked_by' },
      { taskId: added[3]!.id, type: 'blocked_by' },
    ])
    expect(useProjectList().projects[0]!.taskIds).toEqual(['t1', ...added.map((t) => t.id)])
    // The task already there is left as it was
    expect(useTaskList().tasks.find((t) => t.id === 't1')).toEqual(existing)
  })

  it('saves nothing when a task is refused, marking its row', async () => {
    const { api, wrapper } = await mountAt('/projects/p')
    await review(wrapper)
    // The stored delivery date is earlier than the page knows, so the last tasks clash
    api.data.projects[0]!.deliveryDate = '2026-12-16'
    await inDialog(wrapper, 'Confirm').trigger('click')
    await flushPromises()
    expect(dialog(wrapper).find('.error[role="alert"]:not(small)').text()).toContain('Nothing was saved.')
    expect(row(wrapper, '1.gate').classes()).toContain('failed')
    expect(row(wrapper, '1.gate').find('small.error').text()).toBe('Due 2026-12-18, after the delivery date (2026-12-16)')
    expect(api.data.tasks).toEqual([existing])
  })

  it('still imports when suggestions are unavailable, counting tasks without an estimate as 2 h', async () => {
    const { api, wrapper } = await mountAt('/projects/p')
    api.suggest = 'unavailable'
    await review(wrapper)
    expect(wrapper.find('.notice').text()).toBe("Effort suggestions weren't available. Tasks without an estimate count as 2 h.")
    expect(row(wrapper, '0.0').find<HTMLInputElement>('.effort input').element.value).toBe('')
    expect(wrapper.find('.summary').text()).toContain('7 h in all')
    await inDialog(wrapper, 'Confirm').trigger('click')
    await flushPromises()
    expect(useTaskList().tasks.find((t) => t.name === 'v1 · Outline')).not.toHaveProperty('effortMinutes')
  })

  it('reads the roadmap again with a new skip list', async () => {
    const { wrapper } = await mountAt('/projects/p')
    await review(wrapper)
    await wrapper.find('.skip input').setValue('Rules, v2')
    await wrapper.find('.skip input').trigger('change')
    await flushPromises()
    expect(titles(wrapper)).toEqual(['Outline', 'Draft chapters', 'v1: done when'])
    await wrapper.find('.skip input').setValue('')
    await wrapper.find('.skip input').trigger('change')
    await flushPromises()
    expect(wrapper.find('tbody[data-phase="Rules"]').exists()).toBe(true)
  })

  it('says when the roadmap has no phases', async () => {
    const { wrapper } = await mountAt('/projects/p')
    await review(wrapper, 'Just some notes\n- a\n- b')
    expect(dialog(wrapper).find('.error').text()).toContain('No tasks found.')
  })

  it('saves nothing on Cancel', async () => {
    const { api, wrapper } = await mountAt('/projects/p')
    await review(wrapper)
    api.requests.length = 0
    await inDialog(wrapper, 'Cancel').trigger('click')
    expect(api.requests).toEqual([])
    expect(api.data.tasks).toEqual([existing])
  })

  it('says why it can’t run without a delivery date, or with one that has passed', async () => {
    const undated = await mountAt('/projects/p', [{ ...thesis, deliveryDate: null }])
    expect(button(undated.wrapper, 'Import tasks').attributes('disabled')).toBeDefined()
    expect(undated.wrapper.find('.roadmap-import .blocked').text()).toBe('Set a delivery date to import tasks: they are spread from today to it.')
    document.body.innerHTML = ''
    const passed = await mountAt('/projects/p', [{ ...thesis, deliveryDate: '2026-12-01' }])
    expect(passed.wrapper.find('.roadmap-import .blocked').text()).toBe('The delivery date (2026-12-01) has passed. Change it to import tasks.')
  })
})

describe('Import tasks in the project form', () => {
  async function importInForm(wrapper: VueWrapper) {
    await review(wrapper)
    await inDialog(wrapper, 'Confirm').trigger('click')
    await flushPromises()
  }
  const tasksFieldset = (wrapper: VueWrapper) => wrapper.findAll('.edit-form fieldset').find((f) => f.find('legend').text().startsWith('Tasks'))!
  const listed = (wrapper: VueWrapper) =>
    tasksFieldset(wrapper).findAll('li').map((li) => li.find('span').text().replace(/\s+/g, ' ').trim())

  it('sits below the task picker, and saves the tasks with a new project in one request', async () => {
    const { api, wrapper } = await mountAt('/projects/new')
    const fieldset = tasksFieldset(wrapper)
    expect(fieldset.find('.roadmap-import button').attributes('disabled')).toBeDefined()
    await wrapper.find('input[placeholder="Project"]').setValue('Thesis two')
    await wrapper.find('input[type="date"]').setValue('2026-12-18')
    expect(fieldset.find('.roadmap-import button').attributes('disabled')).toBeUndefined()

    await importInForm(wrapper)
    // Nothing saved yet: "Write report" is a task elsewhere, not in this new project, so it's created
    expect(api.requests).toEqual(['POST /api/roadmap/suggest'])
    expect(listed(wrapper)).toEqual([
      'v1 · Outline new',
      'v1 · Draft chapters new',
      'v1: done when new',
      'v2 · Write report new',
      'v2 · Print new',
      'v2: done when new',
    ])

    api.requests.length = 0
    await wrapper.find('form').trigger('submit')
    await flushPromises()
    expect(api.requests).toEqual([expect.stringMatching(/^PUT \/api\/projects\//), 'POST /api/usage'])
    expect(api.actions).toEqual([expect.stringMatching(/project_create$/), 'POST /api/usage roadmap_import'])
    const project = useProjectList().projects.find((p) => p.name === 'Thesis two')!
    expect(project.taskIds).toHaveLength(6)
    expect(useTaskList().tasks.filter((t) => project.taskIds.includes(t.id)).map((t) => t.name)).toContain('v2: done when')
  })

  it('adds the tasks to a project being edited, saved with it, and drops them on Cancel', async () => {
    const { api, wrapper } = await mountAt('/projects/p/edit')
    await importInForm(wrapper)
    expect(listed(wrapper)).toContain('v1 · Outline new')
    expect(listed(wrapper)).not.toContain('v2 · Write report new')

    api.requests.length = 0
    await wrapper.findAll('button').find((b) => b.text() === 'Cancel')!.trigger('click')
    await flushPromises()
    expect(api.requests).toEqual([])
    expect(api.data.tasks).toEqual([existing])
  })

  it('saves them as a project edit, counted once as roadmap_import', async () => {
    const { api, wrapper } = await mountAt('/projects/p/edit')
    await importInForm(wrapper)
    api.actions.length = 0
    await wrapper.find('form').trigger('submit')
    await flushPromises()
    expect(api.actions).toEqual(['PUT /api/projects/p project_edit', 'POST /api/usage roadmap_import'])
    expect(api.data.projects[0]!.taskIds).toHaveLength(6)
    expect(api.data.tasks).toHaveLength(6)
  })

  it('removes an imported task, and the others no longer point at it', async () => {
    const { api, wrapper } = await mountAt('/projects/p/edit')
    await importInForm(wrapper)
    const items = tasksFieldset(wrapper).findAll('li')
    const gate = items.find((li) => li.text().includes('v1: done when'))!
    await gate.find('button').trigger('click')
    await wrapper.find('form').trigger('submit')
    await flushPromises()
    const saved = api.data.tasks
    expect(saved.map((t) => t.name)).not.toContain('v1: done when')
    const ids = new Set(saved.map((t) => t.id))
    for (const task of saved) for (const r of task.relations) expect(ids.has(r.taskId)).toBe(true)
  })
})
