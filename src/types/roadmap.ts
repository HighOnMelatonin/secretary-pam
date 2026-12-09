// Reading a markdown roadmap into phases, for Import tasks (README, "Import tasks"). The roadmap's
// layout is the user's own convention, so this only looks for the few markers it uses:
//
//   ## v1 — Core tracking          a phase (any ## heading not on the skip list)
//   **Scope**                      its bullets are tasks; "**Scope — goals**" and the like too
//   - Log every expense
//   **Done when**                  its bullets are what the phase's gate task checks
//   - A month logged without the sheet
//   **Done when:** one line        the same, as a single item
//   **Out of scope:** budgets      left out, with its bullets
//
// A pure function, with no network calls: the same text and skip list always give the same
// phases. A bold line other than these three markers starts a block whose bullets are left out too,
// so a list such as "**Risks**" inside a phase doesn't become tasks.
import { MAX_NAME_LENGTH } from './limits'

export interface RoadmapItem {
  title: string
  description: string // '' when the whole text fits in the title
}

export interface RoadmapPhase {
  label: string // short form for titles: "v1", or the heading up to its first "—"
  heading: string // the whole heading, without its markdown
  scope: RoadmapItem[] // in file order
  doneWhen: string[] // in file order
}

// Sections that aren't phases. Matched against the start of a heading, ignoring case, so "Open
// questions" is skipped by "Open". Editable in the preview, since another roadmap may differ.
export const DEFAULT_SKIP_LIST: readonly string[] = ['Rules', 'Decisions', 'Open']

// A title longer than this is split at its first sentence or colon, the rest becoming the
// description, so the task list stays readable
export const TITLE_SPLIT_LENGTH = 80

type Block = 'plain' | 'scope' | 'done' | 'out' | 'other'

const HEADING = /^(#{1,6})\s+(.*?)\s*#*\s*$/
const BULLET = /^(\s*)(?:[-*+]|\d+[.)])\s+(.*)$/
// A line that starts with bold text, such as "**Scope — goals**" or "**Done when:** text"
const MARKER = /^\s*(?:\*\*|__)(.+?)(?:\*\*|__)\s*(.*)$/
const FENCE = /^\s*(```|~~~)/
const VERSION = /\bv(\d+(?:\.\d+)*)\b/i
// Bullets indented this much or more belong to the bullet above them
const NESTED_INDENT = 2

export function parseRoadmap(markdown: string, skipList: readonly string[] = DEFAULT_SKIP_LIST): RoadmapPhase[] {
  const skip = skipList.map((s) => s.trim().toLowerCase()).filter((s) => s !== '')
  const isSkipped = (heading: string) => skip.some((s) => heading.toLowerCase().startsWith(s))

  const phases: RoadmapPhase[] = []
  // Per phase while it's read: the raw texts of its items, and its plain bullets, which are only
  // its tasks when it has no Scope marker (as in a short "Before retiring the sheet" list)
  let phase: { heading: string; scope: string[]; plain: string[]; doneWhen: string[]; hasScope: boolean } | null = null
  let block: Block = 'plain'
  // The list the last item went into, so an indented line can be added to it
  let current: string[] | null = null
  let inFence = false

  const finish = () => {
    if (!phase) return
    const scope = phase.hasScope ? phase.scope : phase.plain
    phases.push({
      label: labelOf(phase.heading),
      heading: phase.heading,
      scope: scope.map(toItem),
      doneWhen: phase.doneWhen.map(clean),
    })
    phase = null
  }

  const listFor = (b: Block): string[] | null =>
    !phase ? null : b === 'scope' ? phase.scope : b === 'done' ? phase.doneWhen : b === 'plain' ? phase.plain : null

  for (const line of markdown.split(/\r?\n/)) {
    // Code blocks are shown as they are in markdown, so nothing in one is a heading or a bullet
    if (FENCE.test(line)) {
      inFence = !inFence
      continue
    }
    if (inFence) continue

    const heading = HEADING.exec(line)
    if (heading) {
      const level = heading[1]!.length
      // Deeper headings sit inside a phase without ending it
      if (level > 2) continue
      finish()
      current = null
      block = 'plain'
      const text = stripEmphasis(heading[2]!)
      // A # heading ends the phase without starting one, like the text before the first ##
      if (level === 2 && text !== '' && !isSkipped(text)) {
        phase = { heading: text, scope: [], plain: [], doneWhen: [], hasScope: false }
      }
      continue
    }
    if (!phase) continue

    if (line.trim() === '') continue

    const marker = MARKER.exec(line)
    if (marker && !BULLET.test(line)) {
      const name = stripEmphasis(marker[1]!).replace(/:\s*$/, '').trim().toLowerCase()
      const rest = marker[2]!.replace(/^:\s*/, '').trim()
      block = name.startsWith('scope') ? 'scope' : name.startsWith('done when') ? 'done' : name.startsWith('out of scope') ? 'out' : 'other'
      if (block === 'scope') phase.hasScope = true
      const list = listFor(block)
      // "**Done when:** text" is one item; so is text after a Scope marker, so it isn't lost
      if (list && rest !== '') {
        list.push(rest)
        current = list
      } else {
        current = null
      }
      continue
    }

    const bullet = BULLET.exec(line)
    if (bullet) {
      const indent = bullet[1]!.replace(/\t/g, '  ').length
      const text = bullet[2]!.replace(/^\[[ xX]\]\s+/, '') // a task-list bullet's box
      if (indent >= NESTED_INDENT && current && current.length > 0) {
        // A sub-bullet stays with its item, as a line of its description
        current[current.length - 1] += `\n- ${text}`
        continue
      }
      const list = listFor(block)
      if (list) list.push(text)
      current = list
      continue
    }

    // An indented line carries on the item above it; any other line is prose, which ends it
    if (/^\s+/.test(line) && current && current.length > 0) {
      current[current.length - 1] += ` ${line.trim()}`
    } else {
      current = null
    }
  }
  finish()
  return phases
}

// "v1 — Core tracking" -> "v1"; "Before retiring the sheet" stays as it is
function labelOf(heading: string): string {
  const version = VERSION.exec(heading)
  if (version) return `v${version[1]}`
  return heading.split('—')[0]!.trim() || heading
}

// Markdown emphasis and code marks, leaving their text. A link keeps its address in brackets
// after its text, so nothing written is lost.
export function stripEmphasis(text: string): string {
  return text
    .replace(/!?\[([^\]]*)\]\(([^)\s]+)[^)]*\)/g, (_, label: string, url: string) => (label ? `${label} (${url})` : url))
    .replace(/(\*\*|__)(.+?)\1/g, '$2')
    .replace(/(^|[^\w*])\*(?!\s)(.+?)(?<!\s)\*(?!\w)/g, '$1$2')
    .replace(/(^|[^\w])_(?!\s)(.+?)(?<!\s)_(?![\w])/g, '$1$2')
    .replace(/`([^`]*)`/g, '$1')
    .replace(/~~(.+?)~~/g, '$1')
    .trim()
}

const clean = (text: string) =>
  text
    .split('\n')
    .map((line) => stripEmphasis(line))
    .join('\n')

// The title, and the description for whatever didn't fit. A long first line is split at the
// first sentence end or colon; sub-bullets are always description.
export function toItem(raw: string): RoadmapItem {
  const [first = '', ...more] = clean(raw).split('\n')
  const extra = more.join('\n')
  const join = (...parts: string[]) => parts.filter((p) => p !== '').join('\n')

  if (first.length <= TITLE_SPLIT_LENGTH) return { title: first, description: extra }

  const sentence = /[.!?](\s+)/.exec(first)
  const colon = /:\s+/.exec(first)
  const at = [sentence, colon].filter((m) => m !== null && m.index > 0).sort((a, b) => a!.index - b!.index)[0]
  if (at) {
    // The sentence keeps its full stop in the title; a colon is only a separator
    const end = at === sentence ? at.index + 1 : at.index
    const title = first.slice(0, end).trim()
    const rest = first.slice(at.index + at[0].length).trim()
    if (title.length <= MAX_NAME_LENGTH) return { title, description: join(rest, extra) }
  }
  if (first.length <= MAX_NAME_LENGTH) return { title: first, description: extra }
  // Too long for a task name even after splitting: cut at a word, and keep all of it below
  const cut = first.slice(0, MAX_NAME_LENGTH - 1)
  const title = `${cut.slice(0, cut.lastIndexOf(' ') > 0 ? cut.lastIndexOf(' ') : cut.length).trimEnd()}…`
  return { title, description: join(first, extra) }
}
