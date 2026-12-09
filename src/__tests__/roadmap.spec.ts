import { describe, it, expect } from 'vitest'
import { DEFAULT_SKIP_LIST, parseRoadmap, stripEmphasis, toItem } from '../types/roadmap'

// Laid out like the roadmaps Import tasks is for: v1 to v5, each with Scope, Done when and Out of
// scope, a phase without a Scope marker, and the Rules, Decisions and Open sections around them
const ROADMAP = `# Budget tracker roadmap

Anything before the first ## heading is an introduction.

- not a task

## Rules
- Keep spending under $400 a month
- Never share the sheet

## v1 — Core tracking
**Scope**
- Log every expense from the Telegram bot
- Monthly **summary** page with category totals
- Import last year's sheet: read the CSV export, map its columns to categories and flag rows that match no category

**Done when**
- A month of expenses logged without opening the sheet
- Summary totals match the sheet to the cent

**Out of scope:** shared accounts
- Multi-currency

## v2 — Budgets
**Scope:**
- Monthly budget per category
- *Alert* when a category passes 80%
  - by Telegram message
  - only once a month
- [ ] Roll over unspent budget

**Done when:** Two months of alerts with no false alarms

## v3 — Recurring
**Scope**
1. Recurring expenses such as rent and subscriptions
2. Upcoming bills on the dashboard

**Done when**
- Rent logged by itself for two months

## v4 — Reports
**Scope**
- Year-over-year chart
- Export to CSV

## v5 — Goals and retirement
**Scope — goals**
- Savings goals with target dates
- Progress bar per goal

**Out of scope:**
- Investment tracking

**Scope — retirement**
- Retirement projection from the current savings rate

**Done when**
- Projection checked against the advisor's figures

## Before retiring the sheet
- Export the sheet one last time
- Archive the sheet in Drive

## Decisions
- SGD only

## Open questions
- Should goals be shared?
`

describe('parseRoadmap', () => {
  const phases = parseRoadmap(ROADMAP)

  it('reads each phase in file order and skips Rules, Decisions and Open', () => {
    expect(phases.map((p) => p.label)).toEqual(['v1', 'v2', 'v3', 'v4', 'v5', 'Before retiring the sheet'])
    expect(phases.map((p) => p.heading)).toEqual([
      'v1 — Core tracking',
      'v2 — Budgets',
      'v3 — Recurring',
      'v4 — Reports',
      'v5 — Goals and retirement',
      'Before retiring the sheet',
    ])
  })

  it('counts the scope and done-when items of each phase', () => {
    expect(phases.map((p) => [p.scope.length, p.doneWhen.length])).toEqual([
      [3, 2],
      [3, 1],
      [2, 1],
      [2, 0],
      [3, 1],
      [2, 0],
    ])
  })

  it('leaves out Out of scope lines and their bullets', () => {
    const all = phases.flatMap((p) => [...p.scope.map((s) => `${s.title} ${s.description}`), ...p.doneWhen]).join('\n')
    expect(all).not.toContain('Multi-currency')
    expect(all).not.toContain('shared accounts')
    expect(all).not.toContain('Investment tracking')
  })

  it('reads both of v5 scope blocks, around an Out of scope', () => {
    expect(phases[4]!.scope.map((s) => s.title)).toEqual([
      'Savings goals with target dates',
      'Progress bar per goal',
      'Retirement projection from the current savings rate',
    ])
    expect(phases[4]!.doneWhen).toEqual(["Projection checked against the advisor's figures"])
  })

  it('reads the inline Done when as one item', () => {
    expect(phases[1]!.doneWhen).toEqual(['Two months of alerts with no false alarms'])
  })

  it('takes the plain bullets of a phase with no Scope marker as its tasks', () => {
    expect(phases[5]!.scope.map((s) => s.title)).toEqual(['Export the sheet one last time', 'Archive the sheet in Drive'])
  })

  it('strips emphasis and task-list boxes, and keeps sub-bullets as the description', () => {
    expect(phases[0]!.scope[1]!.title).toBe('Monthly summary page with category totals')
    expect(phases[1]!.scope).toEqual([
      { title: 'Monthly budget per category', description: '' },
      { title: 'Alert when a category passes 80%', description: '- by Telegram message\n- only once a month' },
      { title: 'Roll over unspent budget', description: '' },
    ])
  })

  it('splits a long item at its colon, keeping all of its text', () => {
    expect(phases[0]!.scope[2]).toEqual({
      title: "Import last year's sheet",
      description: 'read the CSV export, map its columns to categories and flag rows that match no category',
    })
  })

  it('reads numbered lists', () => {
    expect(phases[2]!.scope.map((s) => s.title)).toEqual([
      'Recurring expenses such as rent and subscriptions',
      'Upcoming bills on the dashboard',
    ])
  })

  it('gives the same phases for the same text', () => {
    expect(parseRoadmap(ROADMAP)).toEqual(phases)
    expect(JSON.stringify(parseRoadmap(ROADMAP))).toBe(JSON.stringify(phases))
  })

  it('uses the skip list it is given, ignoring case and blanks', () => {
    expect(parseRoadmap(ROADMAP, ['rules', '  ', 'DECISIONS', 'open', 'v4', 'before']).map((p) => p.label)).toEqual([
      'v1',
      'v2',
      'v3',
      'v5',
    ])
    expect(parseRoadmap(ROADMAP, []).map((p) => p.label)).toEqual([
      'Rules',
      'v1',
      'v2',
      'v3',
      'v4',
      'v5',
      'Before retiring the sheet',
      'Decisions',
      'Open questions',
    ])
    expect(DEFAULT_SKIP_LIST).toEqual(['Rules', 'Decisions', 'Open'])
  })

  it('reads Windows line endings the same', () => {
    expect(parseRoadmap(ROADMAP.replace(/\n/g, '\r\n'))).toEqual(phases)
  })

  it('labels a heading without a version by its text up to the first dash', () => {
    expect(parseRoadmap('## Launch — the first public week\n- Post it').map((p) => p.label)).toEqual(['Launch'])
    expect(parseRoadmap('## **Phase 2.1** v2.1 rewrite\n- Do it').map((p) => [p.label, p.heading])).toEqual([
      ['v2.1', 'Phase 2.1 v2.1 rewrite'],
    ])
  })

  it('keeps ### headings inside their phase, and ends the phase at a # heading', () => {
    const text = '## v1\n**Scope**\n- A\n### Detail\n- B\n# Appendix\n- C\n'
    expect(parseRoadmap(text)[0]!.scope.map((s) => s.title)).toEqual(['A', 'B'])
  })

  it('ignores bullets of other bold blocks, and lines in code blocks', () => {
    const text = '## v1\n**Scope**\n- A\n```\n## not a heading\n- not a task\n```\n**Risks**\n- Running late\n**Scope — more**\n- B\n'
    const [phase] = parseRoadmap(text)
    expect(parseRoadmap(text)).toHaveLength(1)
    expect(phase!.scope.map((s) => s.title)).toEqual(['A', 'B'])
  })

  it('adds an indented line to the item above, and stops at prose', () => {
    const text = '## v1\n**Scope**\n- First part\n  carried on\nSome prose.\n  - not nested under anything\n'
    expect(parseRoadmap(text)[0]!.scope).toEqual([
      { title: 'First part carried on', description: '' },
      { title: 'not nested under anything', description: '' },
    ])
  })

  it('keeps text written after a Scope marker as an item', () => {
    expect(parseRoadmap('## v1\n**Scope:** One thing\n- Another')[0]!.scope.map((s) => s.title)).toEqual([
      'One thing',
      'Another',
    ])
  })

  it('returns nothing for text with no phases', () => {
    expect(parseRoadmap('')).toEqual([])
    expect(parseRoadmap('Just notes\n- a\n- b')).toEqual([])
  })
})

describe('toItem', () => {
  it('keeps a short item whole', () => {
    expect(toItem('Write the parser')).toEqual({ title: 'Write the parser', description: '' })
  })

  it('splits a long item after its first sentence', () => {
    const text = 'Write the parser. It reads phases, scope and done-when items, and ignores everything else in the file.'
    expect(toItem(text)).toEqual({
      title: 'Write the parser.',
      description: 'It reads phases, scope and done-when items, and ignores everything else in the file.',
    })
  })

  it('keeps a long item with nowhere to split as the title', () => {
    const text = 'a'.repeat(30) + ' ' + 'b'.repeat(60)
    expect(toItem(text)).toEqual({ title: text, description: '' })
  })

  it('cuts a title past the name limit at a word, keeping all of it in the description', () => {
    const text = Array.from({ length: 60 }, (_, i) => `word${i}`).join(' ')
    const item = toItem(text)
    expect(item.title.length).toBeLessThanOrEqual(200)
    expect(item.title.endsWith('…')).toBe(true)
    expect(item.description).toBe(text)
  })
})

describe('stripEmphasis', () => {
  it('removes bold, italics, code and strikethrough, keeping their text', () => {
    expect(stripEmphasis('**Bold** and __bold__, *it* and _it_, `code`, ~~gone~~')).toBe('Bold and bold, it and it, code, gone')
  })

  it("leaves underscores in words and lone asterisks alone", () => {
    expect(stripEmphasis('rename user_settings to 5 * 3')).toBe('rename user_settings to 5 * 3')
  })

  it('keeps a link address after its text', () => {
    expect(stripEmphasis('See [the docs](https://example.com/docs)')).toBe('See the docs (https://example.com/docs)')
  })
})
