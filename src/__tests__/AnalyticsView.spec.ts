// The analytics view as the app shows it: the dashboard at /analytics, over a fake API, on
// Tuesday 10 November 2026
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { createPinia } from 'pinia'
import Dashboard from '../components/dashboard.vue'
import type { Analytics } from '../types/analytics'
import { createEmptyProject, type Project } from '../types/project'
import { ARCHIVE_TAG_ID } from '../types/tag'
import { emptyAnalytics, fakeApi } from './fakeApi'
import { routerAt } from './helpers'

const project = (id: string, fields: Partial<Project> = {}): Project => ({ ...createEmptyProject(), id, name: id, ...fields })
const projects = [project('Thesis'), project('Garden'), project('Done', { tagIds: [ARCHIVE_TAG_ID] })]

async function mountAnalytics(path = '/analytics') {
  const router = await routerAt(path)
  const wrapper = mount(Dashboard, { global: { plugins: [createPinia(), router] } })
  await flushPromises()
  return { wrapper, router }
}

// Each row's cells' text
const rows = (table: { findAll: (s: string) => { findAll: (s: string) => { text: () => string }[] }[] }) =>
  table.findAll('tbody tr').map((r) => r.findAll('th, td').map((c) => c.text()))

// The query of the last analytics request
function lastQuery(api: ReturnType<typeof fakeApi>) {
  const asked = api.requests.filter((r) => r.startsWith('GET /api/analytics'))
  const url = asked[asked.length - 1]!
  return Object.fromEntries(new URL(url.slice(4), 'http://localhost').searchParams)
}

// Three weeks with something in each metric
function filled(): Analytics {
  const base = emptyAnalytics('2026-10-26', '2026-11-10', 'Asia/Singapore')
  const thesis = { projectId: 'Thesis', name: 'Thesis', archived: false }
  const done = { projectId: 'Done', name: 'Done', archived: true }
  return {
    ...base,
    historyStartedOn: '2026-10-01',
    completion: {
      total: { completed: 42, reopened: 3 },
      weekly: [
        { week: '2026-10-26', completed: 10, reopened: 1 },
        { week: '2026-11-02', completed: 20, reopened: 2 },
        { week: '2026-11-09', completed: 12, reopened: 0 },
      ],
      byProject: [
        { ...thesis, completed: 30, reopened: 3 },
        { ...done, completed: 12, reopened: 0 },
      ],
    },
    deadlines: {
      total: { onTime: 7, late: 2, noDate: 4, onTimePercent: 78 },
      weekly: [
        { week: '2026-10-26', onTime: 3, late: 1, noDate: 1, onTimePercent: 75 },
        { week: '2026-11-02', onTime: 4, late: 1, noDate: 3, onTimePercent: 80 },
        { week: '2026-11-09', onTime: 0, late: 0, noDate: 0, onTimePercent: null },
      ],
      byProject: [{ ...thesis, onTime: 7, late: 2, noDate: 4, onTimePercent: 78 }],
      projects: {
        total: { onTime: 1, late: 0, noDate: 0, onTimePercent: 100 },
        items: [{ ...done, doneOn: '2026-11-04', deadline: '2026-11-06', status: 'on time' }],
      },
    },
    extensions: {
      total: { count: 9, daysAdded: 23, taskCount: 8, taskDays: 16, deliveryCount: 1, deliveryDays: 7 },
      weekly: base.weeks.map((week, i) => ({
        week,
        count: [4, 5, 0][i]!,
        daysAdded: [10, 13, 0][i]!,
        taskCount: 0,
        taskDays: 0,
        deliveryCount: 0,
        deliveryDays: 0,
      })),
      byProject: [{ ...thesis, count: 9, daysAdded: 23, taskCount: 8, taskDays: 16, deliveryCount: 1, deliveryDays: 7 }],
    },
  }
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date(2026, 10, 10, 12))
})

afterEach(() => {
  vi.useRealTimers()
  localStorage.clear()
})

describe('Analytics', () => {
  it('shows each metric: a headline, a weekly chart and a table by project', async () => {
    const api = fakeApi({ projects })
    api.analytics = filled()
    const { wrapper } = await mountAnalytics()

    const sections = wrapper.findAll('section.metric')
    expect(sections).toHaveLength(3)
    const [completion, deadlines, extensions] = sections as [typeof sections[0], typeof sections[0], typeof sections[0]]

    expect(completion.find('.headline').text()).toBe('42 tasks done, 3 reopened')
    expect(rows(completion.find('.table-wrap'))).toEqual([
      ['Thesis', '30', '3'],
      ['Done archived', '12', '0'],
    ])

    expect(deadlines.find('.headline').text()).toBe('78% on time')
    expect(deadlines.find('.detail').text()).toBe('7 on time, 2 late, 4 with no due date')
    expect(deadlines.find('.weekly-chart tbody').text()).toContain('–') // a week with no dated tasks
    expect(deadlines.text()).toContain('1 project completed, 100% by their delivery date.')
    const tables = deadlines.findAll('.table-wrap')
    expect(rows(tables[tables.length - 1]!)).toEqual([['Done', '4 November 2026', '6 November 2026', 'on time']])

    expect(extensions.find('.headline').text()).toBe('9 extensions, +23 days')
    expect(extensions.find('.detail').text()).toMatch(/^8 due dates \(\+16\),\s+1 delivery date \(\+7\)$/)
    expect(rows(extensions.find('.table-wrap'))).toEqual([['Thesis', '9', '+23', '8', '1']])

    // Each chart has one bar per week with something in it, and its numbers in a table
    const charts = wrapper.findAll('.weekly-chart')
    expect(charts).toHaveLength(3)
    expect(charts.map((c) => c.findAll('path.bar').length)).toEqual([3, 2, 2])
    expect(charts[0]!.find('svg').attributes('aria-label')).toContain('the numbers are in the table below')
    expect(rows(charts[0]!.find('.numbers'))).toEqual([
      ['26 Oct', '10'],
      ['2 Nov', '20'],
      ['9 Nov', '12'],
    ])
  })

  it('asks for the last 12 weeks by default, in the browser time zone, and follows the range and project', async () => {
    const api = fakeApi({ projects })
    const { wrapper, router } = await mountAnalytics()
    expect(lastQuery(api)).toEqual({ from: '2026-08-24', to: '2026-11-10', tz: Intl.DateTimeFormat().resolvedOptions().timeZone })

    const [range, projectFilter] = wrapper.findAll('.toolbar select')
    await range!.setValue('4')
    await flushPromises()
    expect(router.currentRoute.value.query.weeks).toBe('4')
    expect(lastQuery(api)).toMatchObject({ from: '2026-10-19', to: '2026-11-10' })

    // Archived projects can be picked too
    expect(projectFilter!.findAll('optgroup').map((g) => [g.attributes('label'), g.findAll('option').map((o) => o.text())])).toEqual([
      ['Live', ['Garden', 'Thesis']],
      ['Archived', ['Done']],
    ])
    await projectFilter!.setValue('Done')
    await flushPromises()
    expect(router.currentRoute.value.query).toEqual({ weeks: '4', project: 'Done' })
    expect(lastQuery(api)).toMatchObject({ from: '2026-10-19', projectId: 'Done' })

    await projectFilter!.setValue('')
    await flushPromises()
    expect(router.currentRoute.value.query).toEqual({ weeks: '4' })
    expect(lastQuery(api).projectId).toBeUndefined()
  })

  it('takes the range from the address, and ignores one it does not offer', async () => {
    const api = fakeApi({ projects })
    await mountAnalytics('/analytics?weeks=26')
    expect(lastQuery(api).from).toBe('2026-05-18')
    await mountAnalytics('/analytics?weeks=7')
    expect(lastQuery(api).from).toBe('2026-08-24')
  })

  it('says when nothing has been logged, and when history started inside the range', async () => {
    const api = fakeApi({ projects })
    const { wrapper } = await mountAnalytics()
    expect(wrapper.find('.history-note').text()).toBe('Nothing has been logged yet. Pam starts counting from your next change.')
    expect(wrapper.findAll('.metric .none').map((p) => p.text())).toEqual([
      'No project tasks ticked off in this range.',
      'No project tasks ticked off in this range.',
      'No projects completed in this range.',
      'No due dates or delivery dates moved later in this range.',
    ])
    expect(wrapper.find('.weekly-chart').exists()).toBe(false)

    api.analytics = { ...emptyAnalytics('2026-08-24', '2026-11-10'), historyStartedOn: '2026-11-03' }
    const later = await mountAnalytics()
    expect(later.wrapper.find('.history-note').text()).toBe('History started on 3 November 2026; nothing logged before that.')
  })

  it('shows why the analytics could not be loaded', async () => {
    const api = fakeApi({ projects })
    api.failOn = 'analytics'
    api.failWith = 'Database unavailable'
    const { wrapper } = await mountAnalytics()
    expect(wrapper.find('[role="alert"]').text()).toBe("Couldn't load the analytics: Database unavailable")
  })
})
