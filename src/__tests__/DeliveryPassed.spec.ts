import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia, type Pinia } from 'pinia'
import ProjectDetails from '../components/projectDetails.vue'
import ProjectTile from '../components/projectTile.vue'
import SuggestedList from '../components/suggestedList.vue'
import { ApiConflict } from '../api'
import { useProjectList } from '../stores/projectList'
import type { ProjectForecast } from '../types/forecast'
import { prioritise } from '../types/priority'
import { createEmptyProject, type Project } from '../types/project'
import { DEFAULT_SETTINGS } from '../types/settings'
import { createEmptyTask, type Task } from '../types/task'
import { button, memoryRouter } from './helpers'

const tasks: Task[] = [
  { ...createEmptyTask(), id: 't1', name: 'Write report', completed: true },
  { ...createEmptyTask(), id: 't2', name: 'Review slides' },
]
const project: Project = { ...createEmptyProject(), id: 'p1', name: 'Thesis', deliveryDate: '2026-11-09', taskIds: ['t1', 't2'] }
const reasonText = '"Thesis" delivery date passed 7 days ago, 1 task open: it should finish 2026-11-16.'
const passed: ProjectForecast = {
  projectId: 'p1',
  name: 'Thesis',
  deliveryDate: '2026-11-09',
  openHours: 2,
  finish: '2026-11-16',
  workingDaysLeft: -5,
  pace: 'passed',
  paceReason: { code: 'pace', params: {}, text: reasonText },
}

let pinia: Pinia
let save: ReturnType<typeof vi.fn>

beforeEach(() => {
  pinia = createPinia()
  setActivePinia(pinia)
  save = vi.fn().mockResolvedValue(undefined)
  useProjectList().saveProject = save as never
})

afterEach(() => vi.restoreAllMocks())

const mountTile = (pace: ProjectForecast | null = passed) =>
  mount(ProjectTile, { props: { project, tasks, tags: [], pace }, global: { plugins: [pinia, memoryRouter()] } })

describe('the Delivery date passed flag', () => {
  it('shows on a passed project in place of overdue and the pace badge, with New date and Clear date', () => {
    const wrapper = mountTile()
    const flag = wrapper.find('.tag.pace-passed')
    expect(flag.text()).toBe(`Delivery date passed (${reasonText})`)
    expect(flag.attributes('title')).toBe(reasonText)
    expect(wrapper.find('.tag.overdue').exists()).toBe(false)
    expect(wrapper.findAll('.tag.pace')).toHaveLength(1)
    expect(button(wrapper, 'New date…').exists()).toBe(true)
    expect(button(wrapper, 'Clear date').exists()).toBe(true)
  })

  it("doesn't show without the 'passed' pace, where the overdue tag stays", () => {
    const wrapper = mountTile({ ...passed, pace: 'behind' })
    expect(wrapper.find('.delivery-passed').exists()).toBe(false)
    expect(wrapper.find('.tag.overdue').exists()).toBe(true)
  })

  it('shows on the project page too', () => {
    const wrapper = mount(ProjectDetails, {
      props: { project, tasks, tags: [], pace: passed },
      global: { plugins: [pinia, memoryRouter()] },
    })
    expect(wrapper.find('.tag.pace-passed').exists()).toBe(true)
    expect(wrapper.find('.tag.overdue').exists()).toBe(false)
  })

  it('saves a new date, changing only the delivery date, without opening or closing the tile', async () => {
    const wrapper = mountTile()
    await button(wrapper, 'New date…').trigger('click')
    await wrapper.find('input[type="date"]').setValue('2026-12-10')
    await wrapper.find('form.new-date').trigger('submit')
    await flushPromises()

    expect(save).toHaveBeenCalledExactlyOnceWith({ project: { ...project, deliveryDate: '2026-12-10' } })
    expect(wrapper.find('.preview').exists()).toBe(false)
    expect(wrapper.find('input[type="date"]').exists()).toBe(false)
  })

  it('opens the project form with the new date when it clashes with a task', async () => {
    save.mockRejectedValue(new ApiConflict('clash', []))
    const wrapper = mountTile()
    await button(wrapper, 'New date…').trigger('click')
    await wrapper.find('input[type="date"]').setValue('2026-12-10')
    await wrapper.find('form.new-date').trigger('submit')
    await flushPromises()

    expect(wrapper.emitted('deliveryClash')).toEqual([[{ ...project, deliveryDate: '2026-12-10' }]])
    expect(wrapper.find('[role="alert"]').exists()).toBe(false)
  })

  it('asks before clearing the date, saying its tasks will have no deadline, then saves null', async () => {
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false)
    const wrapper = mountTile()
    await button(wrapper, 'Clear date').trigger('click')
    expect(confirm).toHaveBeenCalledOnce()
    expect(confirm.mock.calls[0]![0]).toContain('no deadline')
    expect(save).not.toHaveBeenCalled()

    confirm.mockReturnValue(true)
    await button(wrapper, 'Clear date').trigger('click')
    await flushPromises()
    expect(save).toHaveBeenCalledExactlyOnceWith({ project: { ...project, deliveryDate: null } })
  })
})

describe('a Suggested row with a delivery_passed reason', () => {
  it("links the project's name to its page", async () => {
    const today = '2026-11-16'
    const priorities = prioritise(tasks, [project], DEFAULT_SETTINGS, today)
    const router = memoryRouter()
    const wrapper = mount(SuggestedList, {
      props: { priorities, tasks, projects: [project], today, limit: null },
      global: { plugins: [pinia, router] },
    })
    const reason = wrapper.find('.reason small')
    expect(reason.text()).toBe('"Thesis" delivery date passed 7 days ago')
    const link = reason.find('a')
    expect(link.text()).toBe('Thesis')
    expect(link.attributes('href')).toBe('/projects/p1')
  })
})
