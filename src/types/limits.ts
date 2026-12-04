// Limits on what can be saved, shared by the forms and the Worker so they agree. The forms stop
// the user going past them, and the Worker rejects anything past them sent straight to the API.

export const MAX_ID_LENGTH = 100
export const MAX_NAME_LENGTH = 200 // project, task and tag names, and link labels
export const MAX_DESCRIPTION_LENGTH = 10_000
export const MAX_URL_LENGTH = 2_000
export const MAX_LIST_LENGTH = 500 // tasks, links, tags or relations on one project or task

export const MAX_EFFORT_MINUTES = 60_000 // a task's estimate: up to 1,000 hours
// Not a limit: an estimate over this gets a hint in the task form to break the task up, since
// long tasks are hard to start and to forecast. Saving is never blocked by it.
export const SPLIT_NUDGE_MINUTES = 180

// Settings (src/types/settings.ts)
export const MAX_DAY_CAPACITY_MINUTES = 1_440 // a whole day
export const MIN_BUFFER = 0.5
export const MAX_BUFFER = 5
export const MAX_WEIGHT = 10 // wU and k
export const MAX_HORIZON_DAYS = 10

export const MAX_EMAIL_LENGTH = 254
export const MIN_PASSWORD_LENGTH = 8
export const MAX_PASSWORD_LENGTH = 256

// Schemes a reference link may use. Any other, such as javascript: or data:, could run code in
// the app when the link is clicked.
export const LINK_PROTOCOLS = ['http:', 'https:', 'mailto:']

export function isSafeUrl(url: string) {
  try {
    return LINK_PROTOCOLS.includes(new URL(url).protocol)
  } catch {
    return false // not an absolute URL
  }
}

// For rendering a stored link: links saved before the check was added could still be unsafe, so
// they get no href rather than a clickable one
export const safeHref = (url: string) => (isSafeUrl(url) ? url : undefined)
