// Everything the model is told for Import tasks' suggestions, in one place to tune: the model, its
// instructions, how the items are put to it and the shape its answer must take. What's done with
// the answer is in worker/roadmapSuggest.ts, and how it's checked in src/types/roadmapSuggest.ts.
import { SPLIT_NUDGE_MINUTES } from '../src/types/limits'
import { MAX_SPLIT_PIECES, type SuggestItem } from '../src/types/roadmapSuggest'

// Llama 3.3 70B on Workers AI: good at short structured answers, quick in its fp8 "fast" form, and
// held to RESPONSE_SCHEMA by JSON mode. Another text model with JSON mode can be swapped in here.
export const ROADMAP_MODEL = '@cf/meta/llama-3.3-70b-instruct-fp8-fast'

// Low, so the same items get much the same estimates each time
export const TEMPERATURE = 0.2
export const MAX_TOKENS = 4_096

const SPLIT_HOURS = SPLIT_NUDGE_MINUTES / 60

export const SYSTEM_PROMPT = `You estimate effort for the tasks in one person's project roadmap.
The person works alone, part-time, on their own projects. Estimate focused working hours for
that person to finish each task: realistic, not optimistic, including testing and small fixes.

For each task, give effort_hours, a number of hours (quarter hours are fine, e.g. 1.5).
If effort_hours is over ${SPLIT_HOURS}, also give "split": 2 to ${MAX_SPLIT_PIECES} smaller tasks that together
do the same work, in the order they'd be done, each with a short title (under 80 characters,
starting with a verb) and its own effort_hours, ideally ${SPLIT_HOURS} hours or less each.
If effort_hours is ${SPLIT_HOURS} or less, leave "split" out.

Only estimate the tasks given. Don't add, drop, merge or reorder tasks, and answer for every
index given. Answer with JSON only, in the shape asked for.`

// The tasks, numbered from 0, as JSON so nothing in a title can read as an instruction
export const userPrompt = (items: SuggestItem[]) =>
  `Tasks:\n${JSON.stringify(
    items.map((item, index) => ({ index, title: item.title, ...(item.description ? { details: item.description } : {}) })),
    null,
    1,
  )}\n\nAnswer as {"items": [{"index": 0, "effort_hours": 2}, ...]}.`

export const RESPONSE_SCHEMA = {
  type: 'object',
  properties: {
    items: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          index: { type: 'integer' },
          effort_hours: { type: 'number' },
          split: {
            type: 'array',
            items: {
              type: 'object',
              properties: { title: { type: 'string' }, effort_hours: { type: 'number' } },
              required: ['title', 'effort_hours'],
            },
          },
        },
        required: ['index', 'effort_hours'],
      },
    },
  },
  required: ['items'],
}
