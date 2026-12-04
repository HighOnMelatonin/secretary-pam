import { describe, it, expect, vi, afterEach } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import TaskForm from '../components/task.vue'
import { createEmptyProject, type Project } from '../types/project'
import type { Tag } from '../types/tag'
import { createEmptyTask, type Task } from '../types/task'
import { button, listedIn, pickName, picker, selectWithOption, suggestedIn } from './helpers'

const task: Task = { ...createEmptyTask(), id: 't1', name: 'Write report' }
const otherTasks = [
  { id: 't1', name: 'Write report' },
  { id: 't2', name: 'Review slides' },
  { id: 't3', name: 'Book room' },
]
const project = (id: string, name: string, taskIds: string[] = []): Project => ({
  ...createEmptyProject(),
  id,
  name,
  taskIds,
})
const projects = [project('p1', 'Thesis', ['t1']), project('p2', 'Website')]

const saved = (wrapper: ReturnType<typeof mount>) =>
  wrapper.emitted<[Task, string[], Record<string, string>]>('save')?.slice(-1)[0]
// The form's date fields are the start date, then the due date
const dateInput = (wrapper: ReturnType<typeof mount>) => wrapper.findAll<HTMLInputElement>('input[type="date"]')[1]!

describe('TaskForm for a new task', () => {
  it('only allows adding once the task has a name', async () => {
    const wrapper = mount(TaskForm)
    expect(button(wrapper, 'Add').attributes('disabled')).toBeDefined()
    await wrapper.find('input[placeholder="Task"]').setValue('Write report')
    expect(button(wrapper, 'Add').attributes('disabled')).toBeUndefined()
  })

  it('emits the filled-in task with a trimmed name, then clears the form', async () => {
    const wrapper = mount(TaskForm)
    await wrapper.find('input[placeholder="Task"]').setValue('  Write report ')
    await dateInput(wrapper).setValue('2026-11-02')
    await wrapper.find('select').setValue('high')
    await wrapper.find('textarea').setValue('Chapter 3')
    await wrapper.find('input[type="checkbox"]').setValue(true)
    await wrapper.find('form').trigger('submit')

    expect(saved(wrapper)).toEqual([
      {
        id: expect.any(String),
        name: 'Write report',
        description: 'Chapter 3',
        dueDate: '2026-11-02',
        relations: [],
        priority: 'high',
        completed: true,
      },
      [],
      {},
    ])
    expect((wrapper.find('input[placeholder="Task"]').element as HTMLInputElement).value).toBe('')
  })
})

describe('TaskForm project assignment', () => {
  it('shows the projects the task is already in', () => {
    const wrapper = mount(TaskForm, { props: { task, projects } })
    expect(listedIn(wrapper, 'Projects')).toEqual(['Thesis'])
    expect(suggestedIn(wrapper, 'Project to add the task to')).toEqual(['Website'])
  })

  it('emits the chosen project ids on save', async () => {
    const wrapper = mount(TaskForm, { props: { task, projects } })

    await wrapper.find('li button').trigger('click') // remove Thesis
    await pickName(wrapper, 'Project to add the task to', 'Website')
    await button(wrapper, 'Assign').trigger('click')
    await wrapper.find('form').trigger('submit')

    expect(saved(wrapper)?.[1]).toEqual(['p2'])
  })

  it('assigns a project left picked in the field when the task is added, without Assign', async () => {
    const wrapper = mount(TaskForm, { props: { projects } })
    const field = picker(wrapper, 'Project to add the task to')
    expect(field.element.value).toBe('') // starts empty, so untouched means unassigned
    expect(field.attributes('placeholder')).toBe('Add to project…')

    await wrapper.find('input[placeholder="Task"]').setValue('Write report')
    await field.setValue('website') // typed in full, in any case
    await wrapper.find('form').trigger('submit')

    expect(saved(wrapper)?.[1]).toEqual(['p2'])
  })

  it('uses projectIds over the projects when given, e.g. to restore an unsaved choice', () => {
    const wrapper = mount(TaskForm, { props: { task, projects, projectIds: ['p2'] } })
    expect(listedIn(wrapper, 'Projects')).toEqual(['Website'])
  })

  it('starts a new task in no projects', () => {
    const wrapper = mount(TaskForm, { props: { projects } })
    expect(listedIn(wrapper, 'Projects')).toEqual([])
    expect(wrapper.text()).toContain('Not in any project.')
  })
})

describe("TaskForm checks the due date against its projects' deadlines", () => {
  const dated = [
    { ...project('p1', 'Thesis', ['t1']), deliveryDate: '2026-11-30' },
    { ...project('p2', 'Website'), deliveryDate: '2026-11-30' },
  ]

  it('blocks assigning a project due before the task, but only once both dates are set', async () => {
    const wrapper = mount(TaskForm, { props: { projects: dated } })
    await pickName(wrapper, 'Project to add the task to', 'Website')
    expect(wrapper.find('.date-error').exists()).toBe(false)
    expect(button(wrapper, 'Assign').attributes('disabled')).toBeUndefined()

    await dateInput(wrapper).setValue('2026-12-05')
    expect(wrapper.find('.date-error').text()).toContain(
      "This task is due 2026-12-05, after Website's deadline (2026-11-30).",
    )
    expect(button(wrapper, 'Assign').attributes('disabled')).toBeDefined()

    await button(wrapper, 'Move task to 2026-11-30').trigger('click')
    expect(dateInput(wrapper).element.value).toBe('2026-11-30')
    expect(wrapper.find('.date-error').exists()).toBe(false)
    expect(button(wrapper, 'Assign').attributes('disabled')).toBeUndefined()
  })

  it("extends the project's deadline when the task is saved", async () => {
    const wrapper = mount(TaskForm, { props: { task: { ...task, dueDate: '2026-12-05' }, projects: [{ ...project('p2', 'Website'), deliveryDate: '2026-11-30' }] } })
    await pickName(wrapper, 'Project to add the task to', 'Website')
    await button(wrapper, 'Extend Website to 2026-12-05').trigger('click')
    expect(wrapper.find('.date-error').exists()).toBe(false)

    await button(wrapper, 'Assign').trigger('click')
    expect(listedIn(wrapper, 'Projects')).toEqual(['Website deadline extends to 2026-12-05'])
    await wrapper.find('form').trigger('submit')
    expect(saved(wrapper)?.slice(1)).toEqual([['p2'], { p2: '2026-12-05' }])
  })

  it('blocks saving while the due date is after a project the task is in', async () => {
    const wrapper = mount(TaskForm, { props: { task, projects: dated } })
    await dateInput(wrapper).setValue('2026-12-01')
    expect(wrapper.find('.date-error').text()).toContain("after Thesis's deadline (2026-11-30)")
    expect(button(wrapper, 'Save').attributes('disabled')).toBeDefined()
    await wrapper.find('form').trigger('submit')
    expect(saved(wrapper)).toBeUndefined()

    // Clearing the due date leaves nothing to check
    await dateInput(wrapper).setValue('')
    expect(wrapper.find('.date-error').exists()).toBe(false)
    expect(button(wrapper, 'Save').attributes('disabled')).toBeUndefined()
  })

  it('drops the clash, and any extension, when the project is removed', async () => {
    const wrapper = mount(TaskForm, { props: { task: { ...task, dueDate: '2026-12-01' }, projects: dated } })
    await button(wrapper, 'Extend Thesis to 2026-12-01').trigger('click')
    await wrapper.find('li button').trigger('click') // remove Thesis
    await wrapper.find('form').trigger('submit')
    expect(saved(wrapper)?.slice(1)).toEqual([[], {}])
  })
})

describe('TaskForm relations', () => {
  it('links other tasks with a relation type, but never the task itself', async () => {
    const wrapper = mount(TaskForm, { props: { task, availableTasks: otherTasks } })
    expect(suggestedIn(wrapper, 'Task to relate')).toEqual(['Review slides', 'Book room'])

    await selectWithOption(wrapper, 'blocks').setValue('blocks')
    await pickName(wrapper, 'Task to relate', 'Review slides')
    await button(wrapper, 'Link').trigger('click')

    expect(listedIn(wrapper, 'Related tasks')).toEqual(['blocks: Review slides'])
    // A task can only be related once
    await picker(wrapper, 'Task to relate').setValue('')
    expect(suggestedIn(wrapper, 'Task to relate')).toEqual(['Book room'])

    await wrapper.find('form').trigger('submit')
    expect(saved(wrapper)?.[0].relations).toEqual([{ taskId: 't2', type: 'blocks' }])
  })

  it('leaves completed tasks out of the related task suggestions, but keeps relations already made to them', () => {
    const tasks = [...otherTasks, { id: 't4', name: 'Print poster', completed: true }]
    const newTask = mount(TaskForm, { props: { availableTasks: tasks } })
    expect(suggestedIn(newTask, 'Task to relate')).toEqual([
      'Write report',
      'Review slides',
      'Book room',
    ])

    const linked = mount(TaskForm, {
      props: { task: { ...task, relations: [{ taskId: 't4', type: 'blocked_by' }] }, availableTasks: tasks },
    })
    expect(listedIn(linked, 'Related tasks')).toEqual(['blocked by: Print poster'])
    expect(suggestedIn(linked, 'Task to relate')).toEqual(['Review slides', 'Book room'])
  })

  it('names related tasks, falling back to the id for unknown ones', () => {
    const wrapper = mount(TaskForm, {
      props: {
        task: { ...task, relations: [{ taskId: 't2', type: 'blocked_by' }, { taskId: 'gone', type: 'related_to' }] },
        availableTasks: otherTasks,
      },
    })
    expect(listedIn(wrapper, 'Related tasks')).toEqual(['blocked by: Review slides', 'related to: gone'])
  })

  it('removes a relation', async () => {
    const wrapper = mount(TaskForm, {
      props: { task: { ...task, relations: [{ taskId: 't2', type: 'blocks' }] }, availableTasks: otherTasks },
    })
    const relations = wrapper.findAll('fieldset')[1]!
    await relations.find('li button').trigger('click')
    expect(listedIn(wrapper, 'Related tasks')).toEqual([])
  })
})

describe('TaskForm for an existing task', () => {
  it('does not change the original until saved', async () => {
    const original = structuredClone(task)
    const wrapper = mount(TaskForm, { props: { task, projects } })
    expect(button(wrapper, 'Save').exists()).toBe(true)

    await wrapper.find('input[placeholder="Task"]').setValue('Renamed')
    await wrapper.find('input[type="checkbox"]').setValue(true)
    expect(task).toEqual(original)

    await wrapper.find('form').trigger('submit')
    expect(saved(wrapper)?.[0]).toMatchObject({ id: 't1', name: 'Renamed', completed: true })
  })

  it('discards edits, including project changes, and emits cancel', async () => {
    const wrapper = mount(TaskForm, { props: { task, projects } })
    await wrapper.find('input[placeholder="Task"]').setValue('Renamed')
    await wrapper.find('li button').trigger('click') // remove Thesis
    await button(wrapper, 'Cancel').trigger('click')

    expect(wrapper.emitted('cancel')).toHaveLength(1)
    expect((wrapper.find('input[placeholder="Task"]').element as HTMLInputElement).value).toBe('Write report')
    expect(listedIn(wrapper, 'Projects')).toEqual(['Thesis'])
  })
})

describe('TaskForm scheduling', () => {
  // 2026-11-16 is a Monday; the default capacity is 8 hours Monday to Friday
  const today = '2026-11-16'
  const estimateInput = (wrapper: ReturnType<typeof mount>) => wrapper.find<HTMLInputElement>('input[inputmode="decimal"]')
  const startInput = (wrapper: ReturnType<typeof mount>) => wrapper.findAll<HTMLInputElement>('input[type="date"]')[0]!
  const alerts = (wrapper: ReturnType<typeof mount>) => wrapper.findAll('[role="alert"]').map((a) => a.text())
  const warning = (wrapper: ReturnType<typeof mount>) => wrapper.find('.capacity-warning')

  it('saves the estimate in minutes and the start date', async () => {
    const wrapper = mount(TaskForm, { props: { task, today } })
    await estimateInput(wrapper).setValue('1.5')
    await startInput(wrapper).setValue('2026-11-18')
    await wrapper.find('form').trigger('submit')
    expect(saved(wrapper)![0]).toEqual({ ...task, effortMinutes: 90, startDate: '2026-11-18' })
  })

  it('shows a saved estimate in hours, and leaves both fields out once cleared', async () => {
    const scheduled = { ...task, effortMinutes: 20, startDate: '2026-11-18', pinnedDate: '2026-11-16' }
    const wrapper = mount(TaskForm, { props: { task: scheduled, today } })
    expect(estimateInput(wrapper).element.value).toBe('0.33')
    expect(startInput(wrapper).element.value).toBe('2026-11-18')

    await wrapper.find('form').trigger('submit')
    expect(saved(wrapper)![0]).toEqual(scheduled)

    await estimateInput(wrapper).setValue('')
    await startInput(wrapper).setValue('')
    await wrapper.find('form').trigger('submit')
    // The pinned date isn't in the form, and is kept
    expect(saved(wrapper)![0]).toEqual({ ...task, pinnedDate: '2026-11-16' })
  })

  it('takes a decimal comma, as some phone keyboards only have that', async () => {
    const wrapper = mount(TaskForm, { props: { task, today } })
    await estimateInput(wrapper).setValue('0,5')
    await wrapper.find('form').trigger('submit')
    expect(saved(wrapper)![0]).toEqual({ ...task, effortMinutes: 30 })
  })

  it.each(['abc', '0', '-1', '1000.1', '1,5,0'])('blocks saving an estimate of %s hours', async (value) => {
    const wrapper = mount(TaskForm, { props: { task, today } })
    await estimateInput(wrapper).setValue(value)
    expect(alerts(wrapper)).toEqual(['Enter the estimate in hours: more than 0 and at most 1000.'])
    expect(button(wrapper, 'Save').attributes('disabled')).toBeDefined()
  })

  it('blocks saving while the start date is after the due date', async () => {
    const wrapper = mount(TaskForm, { props: { task: { ...task, dueDate: '2026-11-20' }, today } })
    await startInput(wrapper).setValue('2026-11-21')
    expect(alerts(wrapper)).toEqual(['The start date is after the due date. Move one of them.'])
    expect(button(wrapper, 'Save').attributes('disabled')).toBeDefined()

    await startInput(wrapper).setValue('2026-11-20')
    expect(alerts(wrapper)).toEqual([])
    expect(button(wrapper, 'Save').attributes('disabled')).toBeUndefined()
  })

  it('warns, without blocking, when the estimate is more than the working time before the due date', async () => {
    // Monday to Wednesday is 24 hours
    const wrapper = mount(TaskForm, { props: { task: { ...task, dueDate: '2026-11-18' }, today } })
    await estimateInput(wrapper).setValue('24')
    expect(warning(wrapper).exists()).toBe(false)

    await estimateInput(wrapper).setValue('25')
    expect(warning(wrapper).text()).toBe(
      'Only 24 h of working time from today to the due date, less than this estimate. You can still save it.',
    )
    expect(button(wrapper, 'Save').attributes('disabled')).toBeUndefined()

    // From the start date when it's later than today
    await startInput(wrapper).setValue('2026-11-18')
    expect(warning(wrapper).text()).toContain('Only 8 h of working time from 2026-11-18 to the due date')
  })

  it('uses the capacity it is given, and says when there is no time left at all', async () => {
    const capacity = { mon: 120, tue: 0, wed: 0, thu: 0, fri: 0, sat: 0, sun: 0 }
    const wrapper = mount(TaskForm, { props: { task: { ...task, dueDate: '2026-11-18' }, today, capacity } })
    await estimateInput(wrapper).setValue('3')
    expect(warning(wrapper).text()).toContain('Only 2 h of working time from today')

    await wrapper.setProps({ task: { ...task, dueDate: '2026-11-13', effortMinutes: 60 } })
    expect(warning(wrapper).text()).toBe(
      "There's no working time left from today to the due date, so this estimate won't fit. You can still save it.",
    )
  })

  it('gives no warning without a due date or an estimate', async () => {
    const wrapper = mount(TaskForm, { props: { task: { ...task, effortMinutes: 6000 }, today } })
    expect(warning(wrapper).exists()).toBe(false)
    await wrapper.setProps({ task: { ...task, dueDate: '2026-11-16' } })
    expect(warning(wrapper).exists()).toBe(false)
  })

  describe('split nudge', () => {
    const nudge = (wrapper: ReturnType<typeof mount>) => wrapper.find('.split-nudge')

    it('shows over 3 hours, and not at 3 hours or for a blank or invalid estimate', async () => {
      const wrapper = mount(TaskForm, { props: { task, today } })
      expect(nudge(wrapper).exists()).toBe(false)
      await estimateInput(wrapper).setValue('3')
      expect(nudge(wrapper).exists()).toBe(false)

      await estimateInput(wrapper).setValue('3.5')
      expect(nudge(wrapper).text()).toBe(
        "That's over 3 hours. Consider breaking it into smaller tasks; you can link them as subtasks.",
      )
      // A hint, not an error
      expect(nudge(wrapper).attributes('aria-live')).toBe('polite')
      expect(nudge(wrapper).attributes('role')).toBeUndefined()
      expect(estimateInput(wrapper).attributes('aria-invalid')).toBeUndefined()

      for (const value of ['', 'abc']) {
        await estimateInput(wrapper).setValue(value)
        expect(nudge(wrapper).exists()).toBe(false)
      }
    })

    it("doesn't stop the save, and saves the estimate unchanged", async () => {
      const wrapper = mount(TaskForm, { props: { task, today } })
      await estimateInput(wrapper).setValue('3.5')
      expect(button(wrapper, 'Save').attributes('disabled')).toBeUndefined()
      await wrapper.find('form').trigger('submit')
      expect(saved(wrapper)![0]).toEqual({ ...task, effortMinutes: 210 })
    })

    it('shows after the working-time hint when both apply', async () => {
      // Monday to Wednesday is 24 hours
      const wrapper = mount(TaskForm, { props: { task: { ...task, dueDate: '2026-11-18' }, today } })
      await estimateInput(wrapper).setValue('25')
      const hints = wrapper.findAll('.capacity-warning, .split-nudge').map((h) => h.classes()[0])
      expect(hints).toEqual(['capacity-warning', 'split-nudge'])
    })
  })
})

describe('TaskForm blocking loops', () => {
  // t2 blocks t3, stored on t3 as blocked by
  const others = [
    { id: 't1', name: 'Write report', relations: [] },
    { id: 't2', name: 'Review slides', relations: [] },
    { id: 't3', name: 'Book room', relations: [{ taskId: 't2', type: 'blocked_by' as const }] },
  ]

  it('blocks saving relations that would make a loop, naming the tasks in it', async () => {
    const editing = { ...task, relations: [{ taskId: 't2', type: 'blocks' as const }] }
    const wrapper = mount(TaskForm, { props: { task: editing, availableTasks: others } })
    await selectWithOption(wrapper, 'blocked_by').setValue('blocked_by')
    await pickName(wrapper, 'Task to relate', 'Book room')

    // Picked but not linked yet still counts, since saving links it
    const message =
      'This would make a loop of blocking tasks: "Book room" blocks "Write report", which blocks "Review slides", ' +
      'which blocks "Book room". Remove one of these relations.'
    expect(wrapper.find('[role="alert"]').text()).toBe(message)
    expect(button(wrapper, 'Save').attributes('disabled')).toBeDefined()

    await button(wrapper, 'Link').trigger('click')
    expect(wrapper.find('[role="alert"]').text()).toBe(message)

    await wrapper.findAll('li').find((li) => li.text().startsWith('blocks'))!.find('button').trigger('click')
    expect(wrapper.find('[role="alert"]').exists()).toBe(false)
    expect(button(wrapper, 'Save').attributes('disabled')).toBeUndefined()
  })

  it('lets a task already in a loop be saved as long as no new loop is made', async () => {
    const looped = [
      { id: 't1', name: 'Write report', relations: [{ taskId: 't2', type: 'blocks' as const }] },
      { id: 't2', name: 'Review slides', relations: [{ taskId: 't1', type: 'blocks' as const }] },
    ]
    const wrapper = mount(TaskForm, { props: { task: { ...task, relations: looped[0]!.relations }, availableTasks: looped } })
    expect(wrapper.find('[role="alert"]').exists()).toBe(false)
    await wrapper.find('form').trigger('submit')
    expect(saved(wrapper)).toBeDefined()
  })
})

describe('TaskForm tags', () => {
  const tags: Tag[] = [
    { id: 'archive', name: 'Archive', color: '#343ca6' },
    { id: 'school', name: 'School', color: '#343ca6' },
    { id: 'work', name: 'Work', color: '#343ca6' },
  ]
  const checkbox = (wrapper: ReturnType<typeof mount>, id: string) =>
    wrapper.find<HTMLInputElement>(`.tag-picker input[type="checkbox"][value="${id}"]`)

  it('offers the tags but Archive, with the task’s own ticked', () => {
    const wrapper = mount(TaskForm, { props: { task: { ...task, tagIds: ['work'] }, tags } })
    expect(wrapper.findAll('.tag-picker label').map((l) => l.text())).toEqual(['School', 'Work'])
    expect(checkbox(wrapper, 'work').element.checked).toBe(true)
    expect(checkbox(wrapper, 'school').element.checked).toBe(false)
  })

  it('saves the ticked tags, leaving tagIds out when none are ticked', async () => {
    const wrapper = mount(TaskForm, { props: { task, tags } })
    await checkbox(wrapper, 'school').setValue(true)
    await wrapper.find('form').trigger('submit')
    expect(saved(wrapper)![0].tagIds).toEqual(['school'])

    await checkbox(wrapper, 'school').setValue(false)
    await wrapper.find('form').trigger('submit')
    expect(saved(wrapper)![0]).not.toHaveProperty('tagIds')
  })

  it('has no tags fieldset with no tags and no createTag', () => {
    const wrapper = mount(TaskForm, { props: { task } })
    expect(wrapper.find('.tag-picker').exists()).toBe(false)
  })

  it('makes a tag from [+] with Enter, ticks it, and doesn’t submit the form', async () => {
    const created: string[] = []
    const createTag = async (name: string): Promise<Tag> => {
      created.push(name)
      return { id: 'hobbies', name, color: '#343ca6' }
    }
    const wrapper = mount(TaskForm, { props: { task, createTag } })
    await wrapper.find('button[aria-label="New tag"]').trigger('click')
    await wrapper.find('input[aria-label="New tag name"]').setValue('Hobbies')
    await wrapper.find('input[aria-label="New tag name"]').trigger('keydown', { key: 'Enter' })
    await flushPromises()
    expect(created).toEqual(['Hobbies'])
    expect(wrapper.emitted('save')).toBeUndefined()

    await wrapper.find('form').trigger('submit')
    expect(saved(wrapper)![0].tagIds).toEqual(['hobbies'])
  })

  it('ticks an existing tag instead of making one with the same name', async () => {
    const created: string[] = []
    const createTag = async (name: string): Promise<Tag> => {
      created.push(name)
      return { id: 'x', name, color: '#343ca6' }
    }
    const wrapper = mount(TaskForm, { props: { task, tags, createTag } })
    await wrapper.find('button[aria-label="New tag"]').trigger('click')
    await wrapper.find('input[aria-label="New tag name"]').setValue('work')
    await button(wrapper, 'Add tag').trigger('click')
    await flushPromises()
    expect(created).toEqual([])
    expect(checkbox(wrapper, 'work').element.checked).toBe(true)
  })

  it('shows why a new tag could not be made, keeping the name', async () => {
    const createTag = async (): Promise<Tag> => {
      throw new Error('There is already a tag with that name')
    }
    const wrapper = mount(TaskForm, { props: { task, createTag } })
    await wrapper.find('button[aria-label="New tag"]').trigger('click')
    await wrapper.find('input[aria-label="New tag name"]').setValue('Hobbies')
    await button(wrapper, 'Add tag').trigger('click')
    await flushPromises()
    expect(wrapper.find('.tag-picker [role="alert"]').text()).toBe(
      'Couldn\'t add "Hobbies": There is already a tag with that name',
    )
    expect(wrapper.find<HTMLInputElement>('input[aria-label="New tag name"]').element.value).toBe('Hobbies')
  })
})

describe('TaskForm cancel', () => {
  it('has a Cancel at the top as well as the bottom, both discarding changes', async () => {
    const wrapper = mount(TaskForm, { props: { task } })
    const cancels = wrapper.findAll('button').filter((b) => b.text() === 'Cancel')
    expect(cancels).toHaveLength(2)
    expect(wrapper.find('header').text()).toContain('Edit task')

    await wrapper.find('input[placeholder="Task"]').setValue('Changed')
    await cancels[0]!.trigger('click')
    expect(wrapper.emitted('cancel')).toHaveLength(1)
    expect(wrapper.find<HTMLInputElement>('input[placeholder="Task"]').element.value).toBe('Write report')
  })

  it('titles a new task as New task', () => {
    expect(mount(TaskForm).find('header').text()).toContain('New task')
  })
})

describe('TaskForm delete', () => {
  afterEach(() => vi.unstubAllGlobals())

  it('deletes the saved task, not the edited draft, once confirmed', async () => {
    const confirm = vi.fn((_message: string) => true)
    vi.stubGlobal('confirm', confirm)
    const wrapper = mount(TaskForm, { props: { task } })
    await wrapper.find('input[placeholder="Task"]').setValue('Changed')
    await button(wrapper, 'Delete').trigger('click')
    expect(confirm).toHaveBeenCalledWith('Delete "Write report"?')
    expect(wrapper.emitted('delete')).toEqual([[task]])
  })

  it('does nothing when the confirmation is declined', async () => {
    vi.stubGlobal('confirm', () => false)
    const wrapper = mount(TaskForm, { props: { task } })
    await button(wrapper, 'Delete').trigger('click')
    expect(wrapper.emitted('delete')).toBeUndefined()
  })

  it('warns that an imported task comes back on the next sync', async () => {
    const confirm = vi.fn((_message: string) => false)
    vi.stubGlobal('confirm', confirm)
    const wrapper = mount(TaskForm, { props: { task: { ...task, googleAccount: 'me@example.com' } } })
    await button(wrapper, 'Delete').trigger('click')
    expect(confirm.mock.calls[0]![0]).toContain('imported again on the next sync')
  })

  it('has no Delete for a new task', () => {
    expect(mount(TaskForm).findAll('button').some((b) => b.text() === 'Delete')).toBe(false)
  })
})

describe('TaskForm for an errand', () => {
  const kindButton = (wrapper: ReturnType<typeof mount>, text: string) =>
    wrapper.findAll('.kind-switch button').find((b) => b.text() === text)!
  const legends = (wrapper: ReturnType<typeof mount>) => wrapper.findAll('legend').map((l) => l.text())

  it('hides the projects, related tasks, priority and start date, and shows its planned day, repeat and checklist', async () => {
    const wrapper = mount(TaskForm, { props: { task, projects, availableTasks: otherTasks } })
    expect(legends(wrapper)).toEqual(['Projects', 'Related tasks'])
    await kindButton(wrapper, 'Errand').trigger('click')
    expect(wrapper.find('h2').text()).toBe('Edit errand')
    expect(legends(wrapper)).toEqual(['Repeats', 'Checklist'])
    expect(wrapper.text()).toContain('Planned day')
    expect(wrapper.text()).not.toContain('Start date')
    expect(wrapper.findAll('select').some((s) => s.text().includes('urgent'))).toBe(false)
  })

  it('saves it in no project, with its recurrence and checklist, and at the default priority', async () => {
    const wrapper = mount(TaskForm, { props: { task: { ...task, priority: 'urgent' }, projects, availableTasks: otherTasks } })
    await kindButton(wrapper, 'Errand').trigger('click')
    const dates = wrapper.findAll<HTMLInputElement>('input[type="date"]')
    await dates[0]!.setValue('2026-11-20')
    await wrapper.find('select[aria-label="How it repeats"]').setValue('weekly')
    for (const day of ['Sat', 'Mon']) await wrapper.findAll('.weekdays button').find((b) => b.text() === day)!.trigger('click')
    const item = wrapper.find('input[aria-label="New checklist item"]')
    await item.setValue('Milk')
    await item.trigger('keydown', { key: 'Enter' })
    await item.setValue('Eggs') // typed but not added: kept on save
    await wrapper.find('form').trigger('submit')

    const [saving, projectIds] = saved(wrapper)!
    expect(projectIds).toEqual([])
    expect(saving).toMatchObject({
      kind: 'errand',
      priority: 'medium',
      pinnedDate: '2026-11-20',
      recurrence: 'weekly:MON,SAT',
      relations: [],
      checklist: [
        { text: 'Milk', done: false },
        { text: 'Eggs', done: false },
      ],
    })
  })

  it('nudges to split an errand estimated at over 3 hours too', async () => {
    const wrapper = mount(TaskForm, { props: { newTask: { ...createEmptyTask(), name: 'Move flat', kind: 'errand' } } })
    await wrapper.find('input[inputmode="decimal"]').setValue('4')
    expect(wrapper.find('.split-nudge').exists()).toBe(true)
  })

  it("won't save an errand planned after its due date, or repeating weekly on no day", async () => {
    const wrapper = mount(TaskForm, { props: { newTask: { ...createEmptyTask(), name: 'Post', kind: 'errand' } } })
    // Not button(wrapper, 'Add'), which would find the checklist's own Add first
    const submit = (w: typeof wrapper) => w.find('button[type="submit"]')
    expect(wrapper.find('h2').text()).toBe('New errand')
    const dates = wrapper.findAll<HTMLInputElement>('input[type="date"]')
    await dates[0]!.setValue('2026-11-21')
    await dates[1]!.setValue('2026-11-20')
    expect(wrapper.text()).toContain('The planned day is after the due date')
    expect(submit(wrapper).attributes('disabled')).toBeDefined()
    await dates[1]!.setValue('2026-11-21') // due the day it's planned for is fine
    expect(submit(wrapper).attributes('disabled')).toBeUndefined()
    await wrapper.find('select[aria-label="How it repeats"]').setValue('weekly')
    expect(wrapper.text()).toContain('Pick at least one day.')
    expect(submit(wrapper).attributes('disabled')).toBeDefined()
  })

  it('reads an errand back in, and drops its recurrence and checklist when it becomes a task again', async () => {
    const shopping: Task = {
      ...task,
      kind: 'errand',
      pinnedDate: '2026-11-16',
      recurrence: 'every:3d',
      checklist: [{ text: 'Milk', done: true }],
    }
    const wrapper = mount(TaskForm, { props: { task: shopping } })
    expect((wrapper.find('select[aria-label="How it repeats"]').element as HTMLSelectElement).value).toBe('every')
    expect((wrapper.find('.every input').element as HTMLInputElement).value).toBe('3')
    await kindButton(wrapper, 'Task').trigger('click')
    await wrapper.find('form').trigger('submit')
    const [saving] = saved(wrapper)!
    expect(saving.kind).toBeUndefined()
    expect(saving.recurrence).toBeUndefined()
    expect(saving.checklist).toBeUndefined()
  })
})
