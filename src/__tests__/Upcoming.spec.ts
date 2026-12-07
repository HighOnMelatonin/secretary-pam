import { afterEach, beforeEach, describe, it, expect, vi } from 'vitest'
import { nextTick } from 'vue'
import { mount } from '@vue/test-utils'
import UpcomingPanel from '../components/upcomingPanel.vue'
import { createEmptyProject, type Project } from '../types/project'
import { ARCHIVE_TAG_ID } from '../types/tag'
import { createEmptyTask, type Task } from '../types/task'
import { addDays, upcomingTasks } from '../types/upcoming'
import { memoryRouter } from './helpers'

const task = (id: string, fields: Partial<Task> = {}): Task => ({ ...createEmptyTask(), id, name: id, ...fields })
const project = (id: string, fields: Partial<Project> = {}): Project => ({ ...createEmptyProject(), id, name: id, ...fields })

describe('addDays', () => {
  it('counts calendar days across month and year ends', () => {
    expect(addDays('2026-10-27', 14)).toBe('2026-11-10')
    expect(addDays('2026-12-25', 7)).toBe('2027-01-01')
    expect(addDays('2026-03-01', -1)).toBe('2026-02-28')
  })
})

describe('upcomingTasks', () => {
  const today = '2026-10-27'
  const ids = (items: { task: Task }[]) => items.map((i) => i.task.id)

  it('splits unfinished tasks due within two weeks into overdue and upcoming, soonest first', () => {
    const { overdue, upcoming } = upcomingTasks(
      [
        task('next week', { dueDate: '2026-11-03' }),
        task('today', { dueDate: '2026-10-27' }),
        task('last day', { dueDate: '2026-11-10' }),
        task('too far', { dueDate: '2026-11-11' }),
        task('late', { dueDate: '2026-10-20' }),
        task('later', { dueDate: '2026-10-26' }),
        task('done', { dueDate: '2026-10-28', completed: true }),
        task('undated'),
      ],
      [],
      today,
    )
    expect(ids(overdue)).toEqual(['late', 'later'])
    expect(ids(upcoming)).toEqual(['today', 'next week', 'last day'])
  })

  it('puts the most urgent first among tasks due the same day', () => {
    const { upcoming } = upcomingTasks(
      [
        task('b', { dueDate: '2026-10-28', priority: 'low' }),
        task('a', { dueDate: '2026-10-28', priority: 'low' }),
        task('c', { dueDate: '2026-10-28', priority: 'urgent' }),
      ],
      [],
      today,
    )
    expect(ids(upcoming)).toEqual(['c', 'a', 'b'])
  })

  it('lists each task with its live projects, and leaves out tasks only in archived ones', () => {
    const tasks = [
      task('both', { dueDate: '2026-10-28' }),
      task('archived only', { dueDate: '2026-10-28' }),
      task('no project', { dueDate: '2026-10-28' }),
    ]
    const projects = [
      project('Thesis', { taskIds: ['both'] }),
      project('Old', { taskIds: ['both', 'archived only'], tagIds: [ARCHIVE_TAG_ID] }),
    ]
    const { upcoming } = upcomingTasks(tasks, projects, today)
    expect(upcoming.map((i) => [i.task.id, i.projects.map((p) => p.id)])).toEqual([
      ['both', ['Thesis']],
      ['no project', []],
    ])
  })
})


describe('UpcomingPanel', () => {
  const today = new Date().toLocaleDateString('en-CA')
  const tasks = [
    task('Write report', { dueDate: addDays(today, -2) }),
    task('Review slides', { dueDate: addDays(today, 3) }),
    task('Book room', { dueDate: addDays(today, 30) }),
  ]
  const projects = [project('p', { name: 'Thesis', taskIds: ['Write report'] })]
  const mountPanel = (props: { tasks?: Task[] } = {}) =>
    mount(UpcomingPanel, { props: { tasks, projects, ...props }, global: { plugins: [memoryRouter()] } })
  const counter = (wrapper: ReturnType<typeof mount>) => wrapper.find('button.overdue-counter')

  // Stands in for the browser's IntersectionObserver; scrollPanel tells the panel whether it's on screen
  let report: (visible: boolean) => void
  function stubObserver() {
    vi.stubGlobal(
      'IntersectionObserver',
      class {
        constructor(callback: (entries: { isIntersecting: boolean }[]) => void) {
          report = (visible) => callback([{ isIntersecting: visible }])
        }
        observe() {}
        disconnect() {}
      },
    )
  }
  const scrollPanel = async (wrapper: ReturnType<typeof mount>, visible: boolean) => {
    report(visible)
    await wrapper.vm.$nextTick()
  }

  afterEach(() => {
    vi.unstubAllGlobals()
    localStorage.clear()
  })

  const shownTasks = (wrapper: ReturnType<typeof mount>) =>
    wrapper.findAll('.group').map((s) => [s.find('h3').text(), s.findAll('.task-name').map((n) => n.text())])
  const toggle = (wrapper: ReturnType<typeof mount>) => wrapper.find('button.collapse-toggle')
  // Two overdue and two coming up, besides the one too far off
  const manyTasks = [
    ...tasks,
    task('Print poster', { dueDate: addDays(today, -1) }),
    task('Send invites', { dueDate: addDays(today, 5) }),
  ]

  it('lists overdue and upcoming tasks with their projects', () => {
    const wrapper = mountPanel()
    const sections = wrapper.findAll('.group').map((s) => [
      s.find('h3').text(),
      s.findAll('.task-name').map((n) => n.text()),
    ])
    expect(sections).toEqual([
      ['Overdue', ['Write report']],
      ['Next 14 days', ['Review slides']],
    ])
    expect(wrapper.findAll('.task-projects').map((p) => p.text())).toEqual(['Thesis', 'No project'])
  })

  it('says when nothing is coming up', () => {
    const wrapper = mountPanel({ tasks: [tasks[2]!] })
    expect(wrapper.findAll('.group')).toEqual([])
    expect(wrapper.text()).toContain('Nothing due in the next 14 days.')
  })

  it('collapses to the first two tasks, keeping their headings, and expands again', async () => {
    const wrapper = mountPanel({ tasks: manyTasks })
    expect(toggle(wrapper).text()).toBe('Show fewer')
    expect(toggle(wrapper).attributes('aria-expanded')).toBe('true')
    expect(toggle(wrapper).attributes('aria-controls')).toBe('upcoming-tasks')

    await toggle(wrapper).trigger('click')
    expect(shownTasks(wrapper)).toEqual([['Overdue', ['Write report', 'Print poster']]])
    expect(toggle(wrapper).text()).toBe('Show all 4')
    expect(toggle(wrapper).attributes('aria-expanded')).toBe('false')
    expect(wrapper.find('.more').text()).toBe('2 more hidden')

    await toggle(wrapper).trigger('click')
    expect(shownTasks(wrapper)).toEqual([
      ['Overdue', ['Write report', 'Print poster']],
      ['Next 14 days', ['Review slides', 'Send invites']],
    ])
    expect(wrapper.find('.more').exists()).toBe(false)
  })

  it('fills a collapsed preview from the next section when fewer than two are overdue', async () => {
    const wrapper = mountPanel({ tasks: [...tasks, task('Send invites', { dueDate: addDays(today, 5) })] })
    await toggle(wrapper).trigger('click')
    expect(shownTasks(wrapper)).toEqual([
      ['Overdue', ['Write report']],
      ['Next 14 days', ['Review slides']],
    ])
  })

  it('offers no collapse button when there are no more than two tasks', () => {
    expect(toggle(mountPanel()).exists()).toBe(false)
  })

  it('remembers being collapsed, and shows every task once there are only two again', async () => {
    await toggle(mountPanel({ tasks: manyTasks })).trigger('click')
    expect(localStorage.getItem('pam.upcomingCollapsed')).toBe('true')

    const wrapper = mountPanel({ tasks: manyTasks })
    expect(toggle(wrapper).text()).toBe('Show all 4')
    await wrapper.setProps({ tasks })
    expect(shownTasks(wrapper)).toEqual([
      ['Overdue', ['Write report']],
      ['Next 14 days', ['Review slides']],
    ])
    expect(wrapper.find('.more').exists()).toBe(false)
  })

  it('starts expanded when storage is blocked', () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('blocked')
    })
    expect(toggle(mountPanel({ tasks: manyTasks })).text()).toBe('Show fewer')
    vi.restoreAllMocks()
  })

  it('emits toggleTask from a check mark, and editTask from Edit', async () => {
    const wrapper = mountPanel()
    await wrapper.find('button[aria-label="Done: Review slides"]').trigger('click')
    await wrapper.find('button[aria-label="Edit task Write report"]').trigger('click')
    expect(wrapper.emitted('toggleTask')).toEqual([[tasks[1]]])
    expect(wrapper.emitted('editTask')).toEqual([[tasks[0]]])
  })

  it('floats an overdue counter once the panel scrolls out of view, which scrolls back to it', async () => {
    stubObserver()
    const wrapper = mountPanel()
    expect(counter(wrapper).exists()).toBe(false)

    await scrollPanel(wrapper, false)
    expect(counter(wrapper).text()).toBe('1 overdue ↑')
    expect(counter(wrapper).attributes('aria-label')).toBe('1 overdue task: back to upcoming tasks')

    const scrollIntoView = vi.fn()
    wrapper.find('section.upcoming').element.scrollIntoView = scrollIntoView
    await counter(wrapper).trigger('click')
    expect(scrollIntoView).toHaveBeenCalledWith({ behavior: 'smooth', block: 'start' })

    await scrollPanel(wrapper, true)
    expect(counter(wrapper).exists()).toBe(false)
  })

  it('shows no counter when nothing is overdue', async () => {
    stubObserver()
    const wrapper = mountPanel({ tasks: [tasks[1]!] })
    await scrollPanel(wrapper, false)
    expect(counter(wrapper).exists()).toBe(false)
  })
})

describe('UpcomingPanel Suggested', () => {
  // A Monday; the default capacity is 8 hours Monday to Friday
  const today = '2026-11-16'
  const tasks = [
    task('Late', { dueDate: '2026-11-13' }),
    task('Crunch', { dueDate: '2026-11-17', effortMinutes: 16 * 60 }),
    task('Pinned', { pinnedDate: today, effortMinutes: 60 }),
    task('Soon', { dueDate: '2026-11-17', priority: 'urgent' }),
    task('Someday', { priority: 'low', effortMinutes: 30 }),
    task('Waiting', { relations: [{ taskId: 'Someday', type: 'blocked_by' }] }),
    task('Later', { startDate: '2026-11-18' }),
  ]
  const projects = [project('p', { name: 'Thesis', taskIds: ['Crunch'] })]
  const mountPanel = (props: Record<string, unknown> = {}) =>
    mount(UpcomingPanel, { props: { tasks, projects, today, ...props }, global: { plugins: [memoryRouter()] } })
  const suggested = async (props: Record<string, unknown> = {}) => {
    const wrapper = mountPanel(props)
    await wrapper.findAll('.mode-switch button').find((b) => b.text() === 'Suggested')!.trigger('click')
    return wrapper
  }
  const shown = (wrapper: ReturnType<typeof mount>) =>
    wrapper.findAll('.group').map((s) => [s.find('h3').text(), s.findAll('.task-name').map((n) => n.text())])
  const row = (wrapper: ReturnType<typeof mount>, name: string) =>
    wrapper.findAll('li.task').find((li) => li.find('.task-name').text() === name)!
  const rowButton = (wrapper: ReturnType<typeof mount>, name: string, text: string) =>
    row(wrapper, name).findAll('button').find((b) => b.text() === text)!

  afterEach(() => localStorage.clear())

  it('starts by date, and switches to the ranked categories, which this browser remembers', async () => {
    const byDate = mountPanel()
    expect(byDate.findAll('.mode-switch button').map((b) => [b.text(), b.attributes('aria-pressed')])).toEqual([
      ['Today', 'false'],
      ['By date', 'true'],
      ['Suggested', 'false'],
    ])
    expect(shown(byDate).map(([heading]) => heading)).toEqual(['Overdue', 'Next 14 days'])

    const wrapper = await suggested()
    expect(shown(wrapper)).toEqual([
      ['Overdue', ['Late']],
      ['Do nowww', ['Crunch', 'Pinned']],
      ['Do next', ['Soon', 'Someday']],
    ])
    expect(localStorage.getItem('pam.upcomingMode')).toBe('suggested')
    expect(shown(mountPanel())[1]![0]).toBe('Do nowww')
  })

  it('says why each task is there, marks pinned, unestimated and looped tasks, and counts the hidden ones', async () => {
    const looped = [
      ...tasks,
      task('A', { relations: [{ taskId: 'B', type: 'blocks' }] }),
      task('B', { relations: [{ taskId: 'A', type: 'blocks' }] }),
    ]
    const wrapper = await suggested({ tasks: looped })
    const reason = (name: string) => [
      row(wrapper, name).find('.reason small').text(),
      row(wrapper, name).findAll('.reason .tag').map((t) => t.text()),
    ]
    expect(reason('Late')).toEqual(['Was due 3 days ago', ['no estimate']])
    expect(reason('Crunch')).toEqual(["Needs all the working time left before it's due", []])
    expect(reason('Pinned')).toEqual(['Pinned to today', ['pinned']])
    expect(reason('A')[1]).toEqual(['no estimate', 'in a loop'])
    expect(row(wrapper, 'Crunch').find('.task-projects').text()).toBe('Thesis')
    expect(wrapper.text()).toContain('Hidden: 1 waiting on other tasks and 1 not started yet.')
  })

  it('shows the first 10 of Do next, then the rest on request', async () => {
    const many = Array.from({ length: 13 }, (_, i) => task(`Task ${String(i).padStart(2, '0')}`))
    const wrapper = await suggested({ tasks: many })
    expect(shown(wrapper)[0]![1]).toHaveLength(10)
    await wrapper.findAll('button').find((b) => b.text() === 'Show 3 more')!.trigger('click')
    expect(shown(wrapper)[0]![1]).toHaveLength(13)
  })

  it('collapses to its first two rows, like the list by date', async () => {
    const wrapper = await suggested()
    await wrapper.find('button.collapse-toggle').trigger('click')
    expect(shown(wrapper)).toEqual([
      ['Overdue', ['Late']],
      ['Do nowww', ['Crunch']],
    ])
    expect(wrapper.find('button.collapse-toggle').text()).toBe('Show all 5')
  })

  it('ranks with the settings it is given', async () => {
    // With 16 hours a day, Crunch has time to spare
    const roomy = {
      capacityMinutes: { mon: 960, tue: 960, wed: 960, thu: 960, fri: 960, sat: 0, sun: 0 },
      buffer: 1,
      wU: 1,
      k: 1,
      horizonDays: 2,
      preset: 'balanced',
    }
    const wrapper = await suggested({ settings: roomy })
    expect(shown(wrapper)[1]).toEqual(['Do nowww', ['Pinned']])
  })

  it('emits the quick actions, never a whole task save', async () => {
    const wrapper = await suggested()
    await rowButton(wrapper, 'Soon', 'Do today').trigger('click')
    await rowButton(wrapper, 'Pinned', 'Unpin').trigger('click')
    await rowButton(wrapper, 'Someday', 'Not today').trigger('click')
    await rowButton(wrapper, 'Someday', 'Priority ↑').trigger('click')
    await rowButton(wrapper, 'Soon', 'Priority ↓').trigger('click')
    const emitted = wrapper.emitted<[Task, unknown]>('action')!.map(([t, action]) => [t.name, action])
    expect(emitted).toEqual([
      ['Soon', { action: 'do_today', today }],
      ['Pinned', { action: 'unpin' }],
      ['Someday', { action: 'not_today', today }],
      ['Someday', { action: 'importance', direction: 'up' }],
      ['Soon', { action: 'importance', direction: 'down' }],
    ])
    expect(wrapper.emitted('toggleTask')).toBeUndefined()
  })

  it('greys out Not today for a task due today or overdue, saying why, and priority past either end', async () => {
    const wrapper = await suggested({ tasks: [...tasks, task('Today', { dueDate: today })] })
    expect(rowButton(wrapper, 'Late', 'Not today').attributes('disabled')).toBeDefined()
    expect(row(wrapper, 'Late').find('.action-note').text()).toBe("It's overdue, so it can't wait until tomorrow")
    expect(row(wrapper, 'Today').find('.action-note').text()).toBe("It's due today, so it can't wait until tomorrow")
    expect(rowButton(wrapper, 'Someday', 'Not today').attributes('disabled')).toBeUndefined()
    expect(rowButton(wrapper, 'Soon', 'Priority ↑').attributes('disabled')).toBeDefined()
    expect(rowButton(wrapper, 'Someday', 'Priority ↓').attributes('disabled')).toBeDefined()
  })

  it('edits the estimate in place, in hours', async () => {
    const wrapper = await suggested()
    await rowButton(wrapper, 'Someday', 'Estimate: 0.5 h').trigger('click')
    const input = row(wrapper, 'Someday').find<HTMLInputElement>('input')
    expect(input.element.value).toBe('0.5')

    await input.setValue('abc')
    expect(row(wrapper, 'Someday').find('[role="alert"]').exists()).toBe(true)
    expect(rowButton(wrapper, 'Someday', 'Save').attributes('disabled')).toBeDefined()

    await input.setValue('2,5')
    await row(wrapper, 'Someday').find('form').trigger('submit')
    await rowButton(wrapper, 'Soon', 'Add estimate').trigger('click')
    await row(wrapper, 'Soon').find('form').trigger('submit') // left blank: no estimate
    await rowButton(wrapper, 'Late', 'Add estimate').trigger('click')
    await rowButton(wrapper, 'Late', 'Cancel').trigger('click')

    expect(wrapper.emitted<[Task, unknown]>('action')!.map(([t, action]) => [t.name, action])).toEqual([
      ['Someday', { action: 'estimate', effortMinutes: 150 }],
      ['Soon', { action: 'estimate', effortMinutes: null }],
    ])
    expect(row(wrapper, 'Late').find('form').exists()).toBe(false)
  })

  const actionTexts = (wrapper: ReturnType<typeof mount>, name: string) =>
    row(wrapper, name).findAll('.row-actions button').map((b) => b.text())

  it('gives a pinned row only Unpin, and the others the rest', async () => {
    const wrapper = await suggested()
    expect(actionTexts(wrapper, 'Pinned')).toEqual(['Unpin'])
    expect(actionTexts(wrapper, 'Someday')).toEqual(['Do today', 'Not today', 'Priority ↑', 'Priority ↓', 'Estimate: 0.5 h'])
  })

  it('keeps hidden actions in the page, so a Tab still reaches them', async () => {
    const wrapper = await suggested()
    expect(row(wrapper, 'Someday').classes()).not.toContain('revealed')
    expect(actionTexts(wrapper, 'Someday')).toHaveLength(5)
  })

  it('keeps the actions out while the estimate is being edited, until Save or Cancel', async () => {
    const wrapper = await suggested()
    await rowButton(wrapper, 'Someday', 'Estimate: 0.5 h').trigger('click')
    expect(row(wrapper, 'Someday').classes()).toContain('revealed')
    await rowButton(wrapper, 'Someday', 'Cancel').trigger('click')
    expect(row(wrapper, 'Someday').classes()).not.toContain('revealed')
  })

  describe('on a touch screen', () => {
    beforeEach(() => {
      vi.stubGlobal('matchMedia', (query: string) => ({
        matches: query === '(hover: none)',
        media: query,
        addEventListener() {},
        removeEventListener() {},
      }))
    })
    afterEach(() => vi.unstubAllGlobals())

    // The rows showing their actions, selected or with the estimate editor open
    const selected = (wrapper: ReturnType<typeof mount>) =>
      wrapper.findAll('li.task').filter((li) => li.classes('revealed')).map((li) => li.find('.task-name').text())
    const expanded = (wrapper: ReturnType<typeof mount>, name: string) =>
      row(wrapper, name).find('.actions-toggle').attributes('aria-expanded')

    it('selects a row on a tap, moves the selection to the next row tapped, and clears it on a tap outside', async () => {
      const wrapper = await suggested()
      const toggle = row(wrapper, 'Soon').find('.actions-toggle')
      expect(toggle.attributes('aria-controls')).toBe(row(wrapper, 'Soon').find('.row-actions').attributes('id'))
      expect(toggle.attributes('aria-label')).toBe('Show actions for Soon')

      await row(wrapper, 'Soon').find('.reason small').trigger('click')
      expect(selected(wrapper)).toEqual(['Soon'])
      expect(expanded(wrapper, 'Soon')).toBe('true')

      await row(wrapper, 'Someday').find('.task-projects').trigger('click')
      expect(selected(wrapper)).toEqual(['Someday'])
      expect(expanded(wrapper, 'Soon')).toBe('false')

      document.body.click()
      await nextTick()
      expect(selected(wrapper)).toEqual([])

      await row(wrapper, 'Someday').trigger('click')
      await row(wrapper, 'Someday').trigger('click')
      expect(selected(wrapper)).toEqual([]) // a second tap puts them away
    })

    it("doesn't select a row on a tap on its check mark or name", async () => {
      const wrapper = await suggested()
      await row(wrapper, 'Soon').find('button.check').trigger('click')
      await row(wrapper, 'Soon').find('.task-name').trigger('click')
      expect(selected(wrapper)).toEqual([])
      expect(wrapper.emitted('toggleTask')).toHaveLength(1)
    })

    it('clears the selection after Do today, and keeps it after a priority step', async () => {
      const wrapper = await suggested()
      await row(wrapper, 'Someday').trigger('click')
      await rowButton(wrapper, 'Someday', 'Priority ↑').trigger('click')
      expect(selected(wrapper)).toEqual(['Someday'])
      await rowButton(wrapper, 'Someday', 'Do today').trigger('click')
      expect(selected(wrapper)).toEqual([])
    })

    it('keeps the actions out while the estimate is being edited', async () => {
      const wrapper = await suggested()
      await row(wrapper, 'Someday').trigger('click')
      await rowButton(wrapper, 'Someday', 'Estimate: 0.5 h').trigger('click')
      await row(wrapper, 'Soon').trigger('click')
      expect(selected(wrapper)).toEqual(['Soon', 'Someday']) // Someday's editor keeps it out too
    })
  })
})

describe('UpcomingPanel Today', () => {
  // A Monday
  const today = '2026-11-16'
  const thesis = project('Thesis', { taskIds: ['Pinned'] })
  const tasks = [
    task('Pinned', { pinnedDate: today }),
    task('Pinned yesterday', { pinnedDate: '2026-11-15' }),
    task('Loose pin', { pinnedDate: today }),
    task('Due today', { dueDate: today }),
    task('Groceries', {
      kind: 'errand',
      pinnedDate: '2026-11-14',
      checklist: [
        { text: 'Milk', done: true },
        { text: 'Eggs', done: false },
      ],
    }),
    task('Post office', { kind: 'errand', pinnedDate: today, dueDate: today }),
    task('Tomorrow errand', { kind: 'errand', pinnedDate: '2026-11-17' }),
    task('Done errand', { kind: 'errand', pinnedDate: today, completed: true }),
  ]
  const mountPanel = () =>
    mount(UpcomingPanel, { props: { tasks, projects: [thesis], today }, global: { plugins: [memoryRouter()] } })
  const todayView = async () => {
    const wrapper = mountPanel()
    await wrapper.findAll('.mode-switch button').find((b) => b.text() === 'Today')!.trigger('click')
    return wrapper
  }
  const names = (wrapper: ReturnType<typeof mount>) => wrapper.findAll('.task-name').map((n) => n.text())

  afterEach(() => localStorage.clear())

  it("lists today's pinned tasks, then today's errands with rolled-over ones, and keeps errands out of By date", async () => {
    expect(names(mountPanel())).not.toContain('Post office')
    const wrapper = await todayView()
    expect(names(wrapper)).toEqual(['Loose pin', 'Pinned', 'Groceries', 'Post office'])
    const groceries = wrapper.findAll('li.task').find((li) => li.find('.task-name').text() === 'Groceries')!
    expect(groceries.find('.carried').text()).toBe('planned 2 days ago')
    expect(groceries.find('.errand-tag').exists()).toBe(true)
    expect(groceries.findAll('.checklist label').map((l) => [l.text(), (l.find('input').element as HTMLInputElement).checked])).toEqual([
      ['Milk', true],
      ['Eggs', false],
    ])
    expect(localStorage.getItem('pam.upcomingMode')).toBe('today')
  })

  it('narrows to what is in no project, which this browser remembers', async () => {
    const wrapper = await todayView()
    await wrapper.find('.filter input').setValue(true)
    expect(names(wrapper)).toEqual(['Loose pin', 'Groceries', 'Post office'])
    expect(localStorage.getItem('pam.todayNoProject')).toBe('true')
    expect(names(mountPanel())).toEqual(['Loose pin', 'Groceries', 'Post office'])
  })

  it('adds an errand from its name with Enter, opens the full form with More, and ticks checklist items', async () => {
    const wrapper = await todayView()
    const input = wrapper.find('.quick-add input')
    await input.setValue('  Buy milk ')
    await wrapper.find('.quick-add').trigger('submit')
    expect(wrapper.emitted('quickAdd')).toEqual([['Buy milk']])
    expect((input.element as HTMLInputElement).value).toBe('')
    // A blank name adds nothing
    await wrapper.find('.quick-add').trigger('submit')
    expect(wrapper.emitted('quickAdd')).toHaveLength(1)

    await input.setValue('Pay rent')
    await wrapper.findAll('.quick-add button').find((b) => b.text() === 'More')!.trigger('click')
    expect(wrapper.emitted('newErrand')).toEqual([['Pay rent']])

    await wrapper.findAll('.checklist input')[1]!.trigger('change')
    const [ticked, index] = (wrapper.emitted('toggleItem') as [Task, number][])[0]!
    expect([ticked.name, index]).toEqual(['Groceries', 1])
  })
})
