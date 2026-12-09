// Integration tests for POST /api/roadmap/suggest (worker/roadmapSuggest.ts). Workers AI only runs
// on Cloudflare, so model.run is replaced: each test says what the model answers, and reads what
// it was sent. Requests go straight to the Worker's fetch, as in usage.spec.ts, so the usage count
// written after the response can be checked too.
import { createExecutionContext, env, waitOnExecutionContext } from 'cloudflare:test'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import worker from '../index'
import { CHUNK_SIZE, model, timing } from '../roadmapSuggest'
import { SYSTEM_PROMPT } from '../roadmapPrompt'
import { signUp } from './helpers'

let session: string
let sent: { role: string; content: string }[][]

beforeEach(async () => {
  session = await signUp()
  sent = []
})

afterEach(() => {
  vi.restoreAllMocks()
  timing.timeoutMs = 30_000
})

// The model answers each chunk with answer(items it was sent)
function modelAnswers(answer: (items: { index: number; title: string; details?: string }[]) => unknown) {
  vi.spyOn(model, 'run').mockImplementation(async (_env, messages) => {
    sent.push(messages)
    const json = messages[1]!.content.slice('Tasks:\n'.length, messages[1]!.content.indexOf('\n\nAnswer as'))
    return answer(JSON.parse(json))
  })
}

// An empty cookie sends the request signed out
async function suggest(body: unknown, cookie = session) {
  const ctx = createExecutionContext()
  const request = new Request('http://localhost/api/roadmap/suggest', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Pam-Client': 'web-desktop', ...(cookie ? { Cookie: cookie } : {}) },
    body: JSON.stringify(body),
  })
  const response = await worker.fetch(request as Request<unknown, IncomingRequestCfProperties>, env as unknown as Env, ctx)
  await waitOnExecutionContext(ctx)
  const text = await response.text()
  return { status: response.status, body: text ? JSON.parse(text) : null }
}

const items = (n: number) => Array.from({ length: n }, (_, i) => ({ title: `Task ${i}`, description: i === 0 ? 'Details' : '' }))

describe('POST /api/roadmap/suggest', () => {
  it('answers with the checked suggestions', async () => {
    modelAnswers(() =>
      JSON.stringify({
        items: [
          { index: 0, effort_hours: 1.5 },
          { index: 1, effort_hours: 6, split: [{ title: 'A', effort_hours: 3 }, { title: 'B', effort_hours: 3 }] },
        ],
      }),
    )
    expect(await suggest({ items: items(2) })).toEqual({
      status: 200,
      body: {
        suggestions: [
          { index: 0, effortMinutes: 90, split: null },
          { index: 1, effortMinutes: 360, split: [{ title: 'A', effortMinutes: 180 }, { title: 'B', effortMinutes: 180 }] },
        ],
        complete: true,
      },
    })
  })

  it('sends the model only the titles and descriptions, with its instructions', async () => {
    modelAnswers(() => ({ items: [] }))
    await suggest({ items: [{ title: 'Log expenses', description: 'From the bot', extra: 'secret $400' }] })
    expect(sent).toHaveLength(1)
    expect(sent[0]![0]).toEqual({ role: 'system', content: SYSTEM_PROMPT })
    expect(sent[0]![1]!.content).toContain('"title": "Log expenses"')
    expect(sent[0]![1]!.content).toContain('"details": "From the bot"')
    expect(sent[0]![1]!.content).not.toContain('secret')
  })

  it('asks about a long list in chunks, numbering each answer back into the whole list', async () => {
    modelAnswers((chunk) => ({ items: chunk.map((item) => ({ index: item.index, effort_hours: Number(item.title.split(' ')[1]) + 1 })) }))
    const n = CHUNK_SIZE * 2 + 3
    const response = await suggest({ items: items(n) })
    expect(sent).toHaveLength(3)
    expect(response.body.complete).toBe(true)
    expect(response.body.suggestions.map((s: { index: number; effortMinutes: number }) => [s.index, s.effortMinutes])).toEqual(
      Array.from({ length: n }, (_, i) => [i, (i + 1) * 60]),
    )
  })

  it('drops a malformed answer, leaving those items unestimated', async () => {
    let call = 0
    modelAnswers((chunk) => (call++ === 0 ? 'Here you go: {not json' : { items: chunk.map((c) => ({ index: c.index, effort_hours: 1 })) }))
    const response = await suggest({ items: items(CHUNK_SIZE + 2) })
    expect(response.status).toBe(200)
    expect(response.body.complete).toBe(false)
    expect(response.body.suggestions.map((s: { index: number }) => s.index)).toEqual([CHUNK_SIZE, CHUNK_SIZE + 1])
  })

  it('keeps the chunks that answered when another fails', async () => {
    let call = 0
    vi.spyOn(console, 'error').mockImplementation(() => {})
    vi.spyOn(model, 'run').mockImplementation(async () => {
      if (call++ === 0) throw new Error('Model overloaded')
      return { items: [{ index: 0, effort_hours: 2 }] }
    })
    const response = await suggest({ items: items(CHUNK_SIZE + 1) })
    expect(response).toEqual({
      status: 200,
      body: { suggestions: [{ index: CHUNK_SIZE, effortMinutes: 120, split: null }], complete: false },
    })
  })

  it('answers 503 when the model fails, so the preview says suggestions are unavailable', async () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {})
    vi.spyOn(model, 'run').mockRejectedValue(new Error('Model overloaded'))
    expect(await suggest({ items: items(2) })).toEqual({ status: 503, body: { error: 'Suggestions are not available right now' } })
    expect(errors).toHaveBeenCalled()
  })

  it('answers 503 when the model takes too long', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    timing.timeoutMs = 20
    vi.spyOn(model, 'run').mockImplementation(() => new Promise(() => {}))
    expect((await suggest({ items: items(1) })).status).toBe(503)
  })

  it('asks the model nothing for no items', async () => {
    modelAnswers(() => ({ items: [] }))
    expect(await suggest({ items: [] })).toEqual({ status: 200, body: { suggestions: [], complete: true } })
    expect(sent).toEqual([])
  })

  it.each([
    ['a body without items', {}, 'Body must be { items }, a list of at most 500 { title, description }'],
    ['too many items', { items: items(501) }, 'Body must be { items }, a list of at most 500 { title, description }'],
    ['an item without a title', { items: [{ description: 'x' }] }, 'items[0]: title must be a non-empty string of at most 200 characters'],
    ['a blank title', { items: [{ title: '  ' }] }, 'items[0]: title must be a non-empty string of at most 200 characters'],
    ['a description that is not text', { items: [{ title: 'a', description: 3 }] }, 'items[0]: description must be a string of at most 10000 characters'],
  ])('refuses %s', async (_, body, error) => {
    modelAnswers(() => ({ items: [] }))
    expect(await suggest(body)).toEqual({ status: 400, body: { error } })
    expect(sent).toEqual([])
  })

  it('needs a signed-in user', async () => {
    modelAnswers(() => ({ items: [] }))
    expect((await suggest({ items: items(1) }, '')).status).toBe(401)
    expect(sent).toEqual([])
  })

  it('is not counted as an action', async () => {
    modelAnswers(() => ({ items: [] }))
    await suggest({ items: items(1) })
    const { results } = await env.DB.prepare('SELECT action FROM usage_counts').all()
    expect(results).toEqual([])
  })

  it('stores nothing', async () => {
    modelAnswers(() => ({ items: [{ index: 0, effort_hours: 1 }] }))
    await suggest({ items: items(1) })
    const { results } = await env.DB.prepare('SELECT count(*) AS n FROM tasks').all<{ n: number }>()
    expect(results[0]!.n).toBe(0)
  })
})
