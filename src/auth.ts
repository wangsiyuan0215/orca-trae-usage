import { spawn, type ChildProcess, type SpawnOptions } from 'node:child_process'
import { existsSync, readFileSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { delimiter, join } from 'node:path'

export const ENTERPRISE_LOGIN = 'trae_tob_browser'
const LOGIN_TIMEOUT_MS = 5 * 60 * 1000

export type AuthState =
  | { kind: 'ready'; token: string; userId: string; expiresAt: string | null }
  | { kind: 'missing-cli' }
  | { kind: 'encrypted' }
  | { kind: 'logged-out' }
  | { kind: 'pat' }
  | { kind: 'expired'; userId: string | null }
  | { kind: 'unsupported'; loginMethod: string | null }

type TraeAuthFile = {
  trae?: {
    access_token?: unknown
    user_id?: unknown
    expires_at?: unknown
    login_method?: unknown
    credential_kind?: unknown
  }
}

let loginChild: ChildProcess | null = null
let loginOutput = ''
let authMtimeAtLogin = 0

export function cliHome(): string {
  // shortcut: Orca workers keep HOME, not TRAECLI_HOME. Custom CLI homes need that env passed through.
  if (process.env.TRAECLI_HOME) return process.env.TRAECLI_HOME
  if (process.env.TRAE_HOME) return join(process.env.TRAE_HOME, 'cli')
  return join(homedir(), '.trae', 'cli')
}

export function authPath(): string {
  return join(cliHome(), 'auth.json')
}

function authMtime(): number {
  return statSync(authPath(), { throwIfNoEntry: false })?.mtimeMs ?? 0
}

export function findTraecli(): string | null {
  const override = process.env.TRAECLI_PATH?.trim()
  if (override && existsSync(override)) return override
  const names = process.platform === 'win32' ? ['traecli.exe', 'traecli.cmd', 'traecli'] : ['traecli']
  const dirs = [
    ...(process.env.PATH || '').split(delimiter),
    join(homedir(), '.local', 'bin'),
    '/usr/local/bin',
    '/opt/homebrew/bin',
    ...(process.platform === 'win32' && process.env.APPDATA ? [join(process.env.APPDATA, 'npm')] : [])
  ]
  for (const dir of dirs) {
    if (!dir) continue
    for (const name of names) {
      const candidate = join(dir, name)
      if (existsSync(candidate)) return candidate
    }
  }
  return null
}

function expired(expiresAt: unknown, now = Date.now()): boolean {
  if (typeof expiresAt !== 'string' && typeof expiresAt !== 'number') return false
  const ms = typeof expiresAt === 'number' ? (expiresAt < 1e12 ? expiresAt * 1000 : expiresAt) : Date.parse(expiresAt)
  return Number.isFinite(ms) && ms <= now
}

export function readAuth(now = Date.now()): AuthState {
  if (!findTraecli()) return { kind: 'missing-cli' }
  const file = authPath()
  if (!existsSync(file)) {
    return existsSync(join(cliHome(), 'traecli_auth.age')) ? { kind: 'encrypted' } : { kind: 'logged-out' }
  }

  let parsed: TraeAuthFile
  try {
    parsed = JSON.parse(readFileSync(file, 'utf8')) as TraeAuthFile
  } catch {
    return { kind: 'logged-out' }
  }

  const trae = parsed.trae
  const loginMethod = typeof trae?.login_method === 'string' ? trae.login_method : null
  const userId = trae?.user_id == null ? null : String(trae.user_id)
  const token = typeof trae?.access_token === 'string' ? trae.access_token : ''
  const expiresAt = typeof trae?.expires_at === 'string' ? trae.expires_at : null

  if (!token) return { kind: 'logged-out' }
  if (loginMethod === 'trae_pat') return { kind: 'pat' }
  if (loginMethod !== ENTERPRISE_LOGIN) return { kind: 'unsupported', loginMethod }
  if (expired(trae?.expires_at, now)) return { kind: 'expired', userId }
  return { kind: 'ready', token, userId: userId || 'unknown', expiresAt }
}

function redact(text: string): string {
  return text.replace(/https?:\/\/\S+/g, '<url>').replace(/[A-Za-z0-9._-]{24,}/g, '<redacted>')
}

function extractUrl(text: string): string | null {
  const match = text.match(/https:\/\/[^\s]+/)
  return match ? match[0] : null
}

export function browserCommand(url: string, platform = process.platform): { command: string; args: string[] } {
  let parsed: URL
  try {
    parsed = new URL(url)
  } catch {
    throw new Error('Enterprise login returned an invalid URL.')
  }
  if (parsed.protocol !== 'https:') throw new Error('Enterprise login returned a non-HTTPS URL.')
  if (platform === 'win32') return { command: 'rundll32', args: ['url.dll,FileProtocolHandler', url] }
  return { command: platform === 'darwin' ? 'open' : 'xdg-open', args: [url] }
}

function openBrowser(url: string): void {
  let spec: { command: string; args: string[] }
  try {
    spec = browserCommand(url)
  } catch {
    return
  }
  const child = spawn(spec.command, spec.args, { stdio: 'ignore', detached: true, windowsHide: true })
  child.on('error', () => {})
  child.unref()
}

export function loginRunning(): boolean {
  return Boolean(loginChild && loginChild.exitCode === null && !loginChild.killed)
}

export function stopLogin(): void {
  if (!loginChild) return
  // A .cmd login runs under cmd.exe; killing only that shell leaves traecli holding the callback port.
  if (process.platform === 'win32' && loginChild.pid) {
    spawn('taskkill', ['/pid', String(loginChild.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true }).on(
      'error',
      () => {}
    )
  } else {
    loginChild.kill('SIGTERM')
  }
  loginChild = null
  loginOutput = ''
}

export function submitLoginCode(code: string): void {
  if (!loginChild?.stdin || loginChild.stdin.destroyed) throw new Error('Enterprise login is not waiting for a code.')
  loginChild.stdin.write(`${code.trim()}\n`)
}

export function loginBrowserOpenFailed(output: string): boolean {
  return /could not open a browser/i.test(output)
}

export async function startEnterpriseLogin(log: (message: string) => void): Promise<void> {
  const bin = findTraecli()
  if (!bin) throw new Error('Trae CLI is not installed.')
  if (loginRunning()) return
  loginOutput = ''
  authMtimeAtLogin = authMtime()

  const options: SpawnOptions = {
    env: { ...process.env, TRAECLI_HOME: cliHome(), TRAE_HOME: process.env.TRAE_HOME || join(homedir(), '.trae') },
    stdio: ['pipe', 'pipe', 'pipe'],
    windowsHide: true
  }
  const child =
    process.platform === 'win32' && /\.(cmd|bat)$/i.test(bin)
      ? spawn(`"${bin.replace(/"/g, '')}"`, ['login', '--enterprise'], { ...options, shell: true })
      : spawn(bin, ['login', '--enterprise'], options)
  loginChild = child
  let opened = false

  const onChunk = (chunk: { toString(encoding?: string): string }) => {
    loginOutput += chunk.toString('utf8')
    const url = extractUrl(loginOutput)
    // CLI already opens the browser; a second window misses localhost callback and shows a paste code.
    if (url && !opened && loginBrowserOpenFailed(loginOutput)) {
      opened = true
      openBrowser(url)
    }
  }
  child.stdout?.on('data', onChunk)
  child.stderr?.on('data', onChunk)
  child.on('exit', (code: number | null) => {
    log(`enterprise login exited code=${code ?? 'null'}`)
    if (loginChild === child) loginChild = null
  })
  log('enterprise login started')
}

export async function waitForEnterpriseLogin(
  log: (message: string) => void,
  timeoutMs = LOGIN_TIMEOUT_MS
): Promise<AuthState> {
  const started = Date.now()
  while (Date.now() - started < timeoutMs) {
    const auth = readAuth()
    // An old, server-rejected token can still look ready; only a rewritten auth.json is a new login.
    if (auth.kind === 'ready' && authMtime() !== authMtimeAtLogin) {
      stopLogin()
      return auth
    }
    if (!loginRunning() && Date.now() - started > 1500) {
      log(`enterprise login ended: ${redact(loginOutput).slice(-200)}`)
      return readAuth()
    }
    await new Promise((resolve) => setTimeout(resolve, 400))
  }
  stopLogin()
  throw new Error('Enterprise login timed out.')
}

export function loginNeedsCode(): boolean {
  return loginRunning() && /paste it below/i.test(loginOutput)
}
