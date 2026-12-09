// POST /api/roadmap/suggest: effort estimates and splits for Import tasks, from Workers AI (the AI
// binding in wrangler.jsonc, with the prompt in roadmapPrompt.ts). The body is { items }, the
// scope items' titles and descriptions only: the rest of the roadmap, such as its Rules or Done
// when lists, may hold personal figures the model doesn't need. Nothing is stored, and the answer
// is only ever shown as suggestions.
//
// Items are asked about in chunks at the same time, so a long roadmap neither waits on one long
// answer nor loses every estimate to one bad one. A chunk that fails, times out or answers with
// something unreadable just leaves its items unestimated. Only when every chunk fails is the
// answer 503, and the preview then says suggestions weren't available; the import works either way.
import { MAX_DESCRIPTION_LENGTH, MAX_LIST_LENGTH, MAX_NAME_LENGTH } from '../src/types/limits'
import { parseSuggestions, type SuggestItem, type SuggestResponse, type Suggestion } from '../src/types/roadmapSuggest'
import { HttpError } from './auth'
import { MAX_TOKENS, RESPONSE_SCHEMA, ROADMAP_MODEL, SYSTEM_PROMPT, TEMPERATURE, userPrompt } from './roadmapPrompt'

export const CHUNK_SIZE = 20
// How long a chunk may take. An object so tests can shorten it.
export const timing = { timeoutMs: 30_000 }

interface Message {
  role: 'system' | 'user'
  content: string
}

// An object so tests can replace run, as they do mailer.send: Workers AI only runs on Cloudflare.
// Returns the model's answer, which JSON mode gives as an object or as text.
export const model = {
  async run(env: Env, messages: Message[]): Promise<unknown> {
    if (!env.AI) throw new Error('The AI binding is not set')
    const output = await env.AI.run(ROADMAP_MODEL, {
      messages,
      response_format: { type: 'json_schema', json_schema: RESPONSE_SCHEMA },
      temperature: TEMPERATURE,
      max_tokens: MAX_TOKENS,
    })
    return (output as { response?: unknown }).response
  },
}

// Fails if the work takes longer than timing.timeoutMs
function withTimeout<T>(work: Promise<T>): Promise<T> {
  const ms = timing.timeoutMs
  let timer: ReturnType<typeof setTimeout> | undefined
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`No answer within ${ms} ms`)), ms)
  })
  return Promise.race([work, timeout]).finally(() => {
    if (timer !== undefined) clearTimeout(timer)
  })
}

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

export function parseSuggestBody(body: unknown): SuggestItem[] {
  const fail = (message: string) => new HttpError(400, message)
  if (!isObject(body) || !Array.isArray(body.items) || body.items.length > MAX_LIST_LENGTH) {
    throw fail(`Body must be { items }, a list of at most ${MAX_LIST_LENGTH} { title, description }`)
  }
  return body.items.map((item: unknown, i: number) => {
    if (!isObject(item) || typeof item.title !== 'string' || item.title.trim() === '' || item.title.length > MAX_NAME_LENGTH) {
      throw fail(`items[${i}]: title must be a non-empty string of at most ${MAX_NAME_LENGTH} characters`)
    }
    const description = item.description ?? ''
    if (typeof description !== 'string' || description.length > MAX_DESCRIPTION_LENGTH) {
      throw fail(`items[${i}]: description must be a string of at most ${MAX_DESCRIPTION_LENGTH} characters`)
    }
    return { title: item.title, description }
  })
}

export async function suggestEfforts(env: Env, body: unknown): Promise<SuggestResponse> {
  const items = parseSuggestBody(body)
  if (items.length === 0) return { suggestions: [], complete: true }

  const chunks: { start: number; items: SuggestItem[] }[] = []
  for (let start = 0; start < items.length; start += CHUNK_SIZE) chunks.push({ start, items: items.slice(start, start + CHUNK_SIZE) })

  const results = await Promise.allSettled(
    chunks.map(async ({ start, items: chunk }) => {
      const raw = await withTimeout(
        model.run(env, [
          { role: 'system', content: SYSTEM_PROMPT },
          { role: 'user', content: userPrompt(chunk) },
        ]),
      )
      // Numbered from 0 within the chunk, so moved back to the whole list's numbers
      return parseSuggestions(raw, chunk.length).map((s): Suggestion => ({ ...s, index: s.index + start }))
    }),
  )

  const failed = results.filter((r) => r.status === 'rejected')
  for (const r of failed) console.error('Roadmap suggestions failed:', String(r.reason))
  if (failed.length === results.length) throw new HttpError(503, 'Suggestions are not available right now')

  const suggestions = results.flatMap((r) => (r.status === 'fulfilled' ? r.value : []))
  return { suggestions, complete: suggestions.length === items.length }
}
