/**
 * A private GitHub repository in memory (`me/data`, token `T`), and what a person does in localkeep's panel. The
 * requests are answered on the browser context, those of the courier page included. Nothing here knows the app: the
 * same file serves every app that uses localkeep. Use it with `test.use({ serviceWorkers: 'block' })`.
 */
import { expect, type BrowserContext, type Page } from '@playwright/test'

export interface FakeGithub {
  /** Sealed files, by path (`localkeep/<app>.lk`). */
  files: Map<string, { bytes: Buffer; sha: string }>
  /** Every request that reached it, as `METHOD path`. */
  calls: string[]
  /** Answers with this status instead, when it gives one: a refusal, an outage. */
  fail?: (method: string, path: string) => number | undefined
}

const REPO = '/repos/me/data'
const TOKEN = 'T'

export function fakeGithub(): FakeGithub {
  return { files: new Map(), calls: [] }
}

let versions = 0

function answer(
  github: FakeGithub,
  method: string,
  path: string,
  token: string | undefined,
  body: string | null,
) {
  const status = github.fail?.(method, path)
  if (status) return [status, {}] as const
  if (token !== `Bearer ${TOKEN}`) return [401, {}] as const
  if (path === REPO) return [200, { private: true, permissions: { push: true } }] as const
  const name = path.slice(`${REPO}/contents/`.length)
  const file = github.files.get(name)
  if (method === 'GET') {
    if (!path.startsWith(`${REPO}/contents/`) || !file)
      return [404, { message: 'Not Found' }] as const
    const { bytes, sha } = file
    return [
      200,
      {
        type: 'file',
        sha,
        size: bytes.length,
        encoding: 'base64',
        content: bytes.toString('base64'),
      },
    ] as const
  }
  const { sha, content } = JSON.parse(body ?? '{}') as { sha?: string; content?: string }
  // As GitHub does: no version named for a file that exists, or another version than the present one
  if (file && sha === undefined) return [422, { message: '"sha" wasn\'t supplied.' }] as const
  if (sha !== file?.sha) return [409, { message: 'does not match' }] as const
  if (method === 'DELETE') github.files.delete(name)
  else
    github.files.set(name, {
      bytes: Buffer.from(content ?? '', 'base64'),
      sha: `sha-${++versions}`,
    })
  return [file ? 200 : 201, {}] as const
}

/** To call on each context (each device) before its first page. */
export async function serveGithub(context: BrowserContext, github: FakeGithub): Promise<void> {
  await context.route('https://api.github.com/**', async (route) => {
    const request = route.request()
    const headers = {
      'access-control-allow-origin': '*',
      'access-control-allow-headers': 'authorization, accept, content-type, x-github-api-version',
      'access-control-allow-methods': 'GET, PUT, DELETE',
    }
    if (request.method() === 'OPTIONS') return route.fulfill({ status: 204, headers })
    const path = decodeURIComponent(new URL(request.url()).pathname)
    github.calls.push(`${request.method()} ${path}`)
    const [status, json] = answer(
      github,
      request.method(),
      path,
      request.headers().authorization,
      request.postData(),
    )
    await route.fulfill({ status, headers, json })
  })
}

/** Every request of a context that leaves the app's own origin, whatever answers it. */
export function requestsOutside(context: BrowserContext, origin: string): string[] {
  const outside: string[] = []
  context.on('request', (request) => {
    if (/^(https?|wss?):/.test(request.url()) && !request.url().startsWith(origin))
      outside.push(request.url())
  })
  return outside
}

export const panel = (page: Page) => page.locator('localkeep-panel')

/** Fills the panel's form in, and saves. */
export async function connectGithub(page: Page): Promise<void> {
  await panel(page).getByLabel('Private repository').fill('me/data')
  await panel(page).getByLabel('Access token').fill(TOKEN)
  await panel(page).getByRole('button', { name: 'Save and sync' }).click()
}

export const expectConnected = (page: Page) =>
  expect(panel(page).getByText('Connected to GitHub')).toBeVisible()

/** What "Copy the setup code" puts on the clipboard. */
export async function copySetupCode(page: Page): Promise<string> {
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write'])
  await panel(page).getByRole('button', { name: 'Copy the setup code' }).click()
  await expect(panel(page).getByRole('status')).toContainText('Copied')
  return page.evaluate(() => navigator.clipboard.readText())
}

export async function enterSetupCode(page: Page, code: string): Promise<void> {
  await panel(page).getByText('I already set this up').click()
  await panel(page).getByLabel('Setup code').fill(code)
  await panel(page).getByRole('button', { name: 'Use this code' }).click()
}

/** Presses "Sync now" and waits until it is over, well or not. */
export async function syncNow(page: Page): Promise<void> {
  const button = panel(page).getByRole('button', { name: 'Sync now' })
  await expect(button).not.toHaveAttribute('aria-disabled')
  await button.click()
  await expect(button).not.toHaveAttribute('aria-disabled')
  await expect(panel(page).getByRole('status')).not.toContainText('Syncing')
}

/** What "clear the browser's data" does to the app. The page must be loaded again after it. */
export async function eraseBrowserData(page: Page): Promise<void> {
  await page.evaluate(async () => {
    localStorage.clear()
    sessionStorage.clear()
    for (const { name } of await indexedDB.databases())
      await new Promise<void>((resolve) => {
        const request = indexedDB.deleteDatabase(name!)
        request.onsuccess = request.onerror = request.onblocked = () => resolve()
      })
  })
}

/** Everything a page's origin keeps in IndexedDB and localStorage, as text, to look for what must not be there. */
export function dumpStorage(page: Page): Promise<string> {
  return page.evaluate(async () => {
    const text = (_key: string, value: unknown): unknown => {
      if (ArrayBuffer.isView(value) || value instanceof ArrayBuffer)
        return new TextDecoder('latin1').decode(value as ArrayBuffer)
      if (value instanceof Map) return [...value]
      return value
    }
    const parts = [JSON.stringify({ ...localStorage })]
    for (const { name } of await indexedDB.databases()) {
      const db = await new Promise<IDBDatabase>((resolve, reject) => {
        const request = indexedDB.open(name!)
        request.onsuccess = () => resolve(request.result)
        request.onerror = () => reject(request.error)
      })
      for (const store of db.objectStoreNames) {
        const values = await new Promise<unknown[]>((resolve, reject) => {
          const request = db.transaction(store).objectStore(store).getAll()
          request.onsuccess = () => resolve(request.result)
          request.onerror = () => reject(request.error)
        })
        parts.push(`${name}/${store}: ${JSON.stringify(values, text)}`)
      }
      db.close()
    }
    return parts.join('\n')
  })
}
