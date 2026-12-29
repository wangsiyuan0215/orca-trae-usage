import type { JsonValue } from 'orca/host'
import type { OrcaWorkerApi } from 'orca/worker'
import { fetchUsage, resetEnterpriseCache, UsageError } from './api'
import {
  loginNeedsCode,
  readAuth,
  startEnterpriseLogin,
  stopLogin,
  submitLoginCode,
  waitForEnterpriseLogin,
  type AuthState
} from './auth'
import { statusLabel, statusUsageText, t, translate } from './i18n'
import { detectLocale } from './locale'
import type { UsageSnapshot, UsageStatus } from './protocol'
import { formatMoney, formatQuota, getBillingCycle, usedPercent } from './usage'

const SNAPSHOT = 'snapshot'
const LOCALE = 'locale'
const REFRESH_MS = 3 * 60 * 1000
const JITTER_MS = 60 * 1000
const MAX_BACKOFF_MS = 30 * 60 * 1000
// Retry quickly while stale/error is shown so a restored network clears the warning without a click.
const RECOVERY_RETRY_MS = 60 * 1000

type StoredSnapshot = {
  enterpriseName: string | null
  cycle: { startAt: number; resetAt: number }
  quotaLimit: number
  money: number
  entries: { name: string; money: number }[]
  updatedAt: number
}

let pollTimer: ReturnType<typeof setTimeout> | null = null
let refreshPromise: Promise<UsageSnapshot> | null = null
let authorizePromise: Promise<void> | null = null
let consecutiveFailures = 0
let notifiedAuth = false
let state: UsageSnapshot = emptyState('loading')

function emptyState(status: UsageStatus, reason: string | null = null): UsageSnapshot {
  return {
    status,
    reason,
    enterpriseName: null,
    cycle: null,
    quotaLimit: null,
    money: null,
    entries: [],
    updatedAt: null,
    refreshing: false,
    error: null,
    needsCode: false
  }
}

function clip(text: string, max: number): string {
  return text.length <= max ? text : `${text.slice(0, max - 1)}…`
}

function authStatus(auth: Exclude<AuthState, { kind: 'ready' }>): { status: UsageStatus; reason: string } {
  if (auth.kind === 'missing-cli') return { status: 'missing-cli', reason: 'Trae CLI is not installed.' }
  if (auth.kind === 'encrypted') {
    return { status: 'encrypted', reason: 'This Trae CLI login is stored encrypted and cannot be read.' }
  }
  if (auth.kind === 'pat') {
    return { status: 'needs-auth', reason: 'Trae CLI is signed in with a personal access token, which cannot query usage.' }
  }
  if (auth.kind === 'expired') return { status: 'needs-auth', reason: 'The Trae CLI enterprise login has expired.' }
  if (auth.kind === 'unsupported') {
    return { status: 'needs-auth', reason: 'Trae CLI is not signed in with enterprise browser login.' }
  }
  return { status: 'needs-auth', reason: 'Trae CLI is not signed in.' }
}

function errorMessage(error: unknown, fallback: string): string {
  return error instanceof Error ? error.message : fallback
}

function snapshotFromStore(value: JsonValue | null): StoredSnapshot | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const row = value as Record<string, JsonValue>
  if (typeof row.updatedAt !== 'number' || typeof row.quotaLimit !== 'number' || typeof row.money !== 'number') return null
  const cycle = row.cycle
  if (!cycle || typeof cycle !== 'object' || Array.isArray(cycle)) return null
  const startAt = (cycle as Record<string, JsonValue>).startAt
  const resetAt = (cycle as Record<string, JsonValue>).resetAt
  if (typeof startAt !== 'number' || typeof resetAt !== 'number') return null
  const entries = Array.isArray(row.entries)
    ? row.entries.flatMap((entry) => {
        if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return []
        const item = entry as Record<string, JsonValue>
        return typeof item.name === 'string' && typeof item.money === 'number' ? [{ name: item.name, money: item.money }] : []
      })
    : []
  return {
    enterpriseName: typeof row.enterpriseName === 'string' ? row.enterpriseName : null,
    cycle: { startAt, resetAt },
    quotaLimit: row.quotaLimit,
    money: row.money,
    entries,
    updatedAt: row.updatedAt
  }
}

function applyStored(stored: StoredSnapshot, status: UsageStatus = 'ready'): void {
  state = {
    ...state,
    status,
    enterpriseName: stored.enterpriseName,
    cycle: stored.cycle,
    quotaLimit: stored.quotaLimit,
    money: stored.money,
    entries: stored.entries,
    updatedAt: stored.updatedAt
  }
}

async function billingResetDay(orca: OrcaWorkerApi): Promise<number> {
  const value = await orca.settings.get('billingResetDay')
  return typeof value === 'number' ? value : 25
}

async function currentLocale(orca: OrcaWorkerApi): Promise<string> {
  const stored = await orca.storage.get(LOCALE)
  return detectLocale(typeof stored === 'string' ? stored : null)
}

function publish(orca: OrcaWorkerApi): Promise<void> {
  orca.panels.post('usage.changed', state)
  return updateStatusBar(orca).catch(() => orca.log('status bar update failed'))
}

async function updateStatusBar(orca: OrcaWorkerApi): Promise<void> {
  const locale = await currentLocale(orca)
  let text = t(locale, 'Trae Usage')
  let tooltip = t(locale, 'Trae CN enterprise usage')
  let tone: 'neutral' | 'warning' | 'danger' = 'neutral'
  let icon: 'zap' | 'refresh' | 'warning' | 'error' = 'zap'

  if (state.refreshing) {
    text = statusLabel(locale, 'Refreshing…')
    tooltip = t(locale, 'Loading current billing cycle usage…')
    icon = 'refresh'
  } else if (state.status === 'missing-cli') {
    text = statusLabel(locale, 'CLI missing')
    tooltip = translate(locale, state.reason) || text
    tone = 'warning'
    icon = 'warning'
  } else if (state.status === 'encrypted' || state.status === 'needs-auth') {
    text = statusLabel(locale, 'Authorize')
    tooltip = translate(locale, state.reason) || text
    tone = 'warning'
    icon = 'warning'
  } else if (state.status === 'waiting-auth') {
    text = statusLabel(locale, 'Waiting…')
    tooltip = t(locale, 'Finish enterprise login in the browser. If a code appears, open the Trae Usage panel and paste it.')
    tone = 'warning'
  } else if (state.status === 'error' && state.updatedAt == null) {
    text = statusLabel(locale, 'Unavailable')
    tooltip = translate(locale, state.error) || text
    tone = 'danger'
    icon = 'error'
  } else if (state.money != null && state.quotaLimit) {
    const used = usedPercent(state.money, state.quotaLimit)
    const left = Math.max(0, 100 - used)
    text = statusUsageText(locale, used.toFixed(2), left.toFixed(2))
    if (used >= 90) tone = 'danger'
    else if (used >= 70) tone = 'warning'
    tooltip = [state.enterpriseName, `${formatMoney(state.money)} / ${formatQuota(state.quotaLimit)}`]
      .filter(Boolean)
      .join(' · ')
    if (state.status === 'stale') tone = 'warning'
  }

  await orca.host.call('statusBar.update', {
    id: 'usage',
    text: clip(text, 64),
    tooltip: clip(tooltip, 256),
    tone,
    icon
  })
}

async function notifyAuth(orca: OrcaWorkerApi): Promise<void> {
  if (notifiedAuth) return
  notifiedAuth = true
  const locale = await currentLocale(orca)
  try {
    await orca.host.call('notifications.show', {
      title: t(locale, 'Trae Usage needs enterprise login'),
      body: t(locale, 'Click the status bar, or open the Trae Usage panel to authorize')
    })
  } catch {
    // Notifications can be denied; the status bar and panel still show the action.
  }
}

async function refresh(orca: OrcaWorkerApi): Promise<UsageSnapshot> {
  if (refreshPromise) return refreshPromise
  refreshPromise = runRefresh(orca).finally(() => {
    refreshPromise = null
  })
  return refreshPromise
}

async function runRefresh(orca: OrcaWorkerApi): Promise<UsageSnapshot> {
  const auth = readAuth()
  // A poll during browser login must not drop the waiting state and its code input.
  if (auth.kind !== 'ready' && authorizePromise) return state
  state = { ...state, refreshing: true, needsCode: loginNeedsCode() }
  await publish(orca)

  if (auth.kind !== 'ready') {
    const blocked = authStatus(auth)
    const stored = snapshotFromStore(await orca.storage.get(SNAPSHOT))
    state = {
      ...emptyState(blocked.status, blocked.reason),
      refreshing: false
    }
    if (stored) applyStored(stored, blocked.status)
    if (blocked.status !== 'missing-cli') await notifyAuth(orca)
    await publish(orca)
    return state
  }

  try {
    const data = await fetchUsage(auth.token, auth.userId)
    const cycle = getBillingCycle({ billingResetDay: await billingResetDay(orca) })
    const stored: StoredSnapshot = {
      enterpriseName: data.enterpriseName,
      cycle: { startAt: cycle.startAt, resetAt: cycle.resetAt },
      quotaLimit: data.quotaLimit,
      money: data.summary.money,
      entries: data.summary.entries.map((entry) => ({ name: entry.name, money: entry.money })),
      updatedAt: Date.now()
    }
    await orca.storage.set(SNAPSHOT, stored)
    applyStored(stored, 'ready')
    state.refreshing = false
    state.error = null
    state.reason = null
    state.needsCode = false
    consecutiveFailures = 0
    notifiedAuth = false
    orca.log(`usage refreshed userId=${auth.userId} models=${stored.entries.length}`)
  } catch (error) {
    const needsAuth = error instanceof UsageError && error.needsAuth
    const retryable = error instanceof UsageError && error.retryable
    if (retryable) consecutiveFailures += 1
    const message = errorMessage(error, 'Usage refresh failed.')
    orca.log(`usage refresh failed userId=${auth.userId}`)
    if (needsAuth) {
      resetEnterpriseCache()
      state = { ...state, status: 'needs-auth', reason: message, error: message, refreshing: false }
      await notifyAuth(orca)
    } else if (state.updatedAt) {
      state = { ...state, status: 'stale', error: message, refreshing: false }
    } else {
      state = { ...state, status: 'error', error: message, refreshing: false }
    }
  }

  await publish(orca)
  return state
}

function nextDelay(): number {
  const recovering = state.status === 'stale' || state.status === 'error'
  const base = Math.min(REFRESH_MS * 2 ** consecutiveFailures, recovering ? RECOVERY_RETRY_MS : MAX_BACKOFF_MS)
  return base + Math.floor(Math.random() * JITTER_MS)
}

function schedule(orca: OrcaWorkerApi): void {
  if (pollTimer) return
  pollTimer = setTimeout(() => {
    pollTimer = null
    void refresh(orca).finally(() => schedule(orca))
  }, nextDelay())
}

function stopSchedule(): void {
  if (pollTimer) clearTimeout(pollTimer)
  pollTimer = null
}

async function finishAuthorize(orca: OrcaWorkerApi): Promise<void> {
  const watch = setInterval(() => {
    const needsCode = loginNeedsCode()
    if (needsCode === state.needsCode) return
    state = { ...state, needsCode }
    publish(orca)
  }, 400)
  try {
    const auth = await waitForEnterpriseLogin((message) => orca.log(message))
    if (auth.kind !== 'ready') {
      const blocked = authStatus(auth)
      state = {
        ...state,
        status: blocked.status,
        reason: blocked.reason,
        needsCode: false
      }
      publish(orca)
      return
    }
    resetEnterpriseCache()
    await refresh(orca)
  } catch (error) {
    const message = errorMessage(error, 'Enterprise login failed.')
    state = { ...state, status: 'needs-auth', reason: message, error: message, needsCode: false }
    publish(orca)
  } finally {
    clearInterval(watch)
  }
}

async function authorize(orca: OrcaWorkerApi): Promise<UsageSnapshot> {
  const current = readAuth()
  if (current.kind === 'missing-cli') {
    state = { ...state, status: 'missing-cli', reason: 'Trae CLI is not installed.', refreshing: false }
    publish(orca)
    return state
  }
  if (authorizePromise) return state
  authorizePromise = Promise.resolve()
  state = {
    ...state,
    status: 'waiting-auth',
    reason: 'Finish enterprise login in the browser.',
    refreshing: false,
    needsCode: false,
    error: null
  }
  publish(orca)
  try {
    await startEnterpriseLogin((message) => orca.log(message))
    state = { ...state, needsCode: loginNeedsCode() }
    publish(orca)
    authorizePromise = finishAuthorize(orca).finally(() => {
      authorizePromise = null
    })
  } catch (error) {
    authorizePromise = null
    const message = errorMessage(error, 'Enterprise login failed.')
    state = { ...state, status: 'needs-auth', reason: message, error: message, needsCode: false }
    publish(orca)
  }
  return state
}

export default async function activate(orca: OrcaWorkerApi): Promise<void> {
  const stored = snapshotFromStore(await orca.storage.get(SNAPSHOT))
  if (stored) applyStored(stored, 'ready')

  orca.panels.handle('usage.get', async () => {
    if (state.status === 'waiting-auth') state = { ...state, needsCode: loginNeedsCode() }
    return state
  })
  orca.panels.handle('usage.refresh', async () => refresh(orca))
  orca.panels.handle('usage.authorize', async () => authorize(orca))
  orca.panels.handle('usage.submitCode', async ({ code }) => {
    if (typeof code !== 'string' || !code.trim()) throw Object.assign(new Error('Code is required.'), { code: 'invalid_params' })
    submitLoginCode(code)
    state = { ...state, needsCode: false }
    publish(orca)
    return state
  })

  orca.commands.register('traeUsage.refresh', async () => {
    const next = await refresh(orca)
    return next.status
  })
  orca.commands.register('traeUsage.authorize', async () => {
    const next = await authorize(orca)
    return next.status
  })
  orca.commands.register('traeUsage.statusBar', async () => {
    if (state.status === 'needs-auth' || state.status === 'encrypted' || state.status === 'waiting-auth') {
      if (state.status !== 'waiting-auth') await authorize(orca)
      return state.status
    }
    const next = await refresh(orca)
    return next.status
  })

  orca.settings.onDidChange(() => {
    void refresh(orca)
  })
  orca.storage.onDidChange((change) => {
    if (change.key === LOCALE) void updateStatusBar(orca)
  })

  await refresh(orca)
  schedule(orca)
}

export async function deactivate(): Promise<void> {
  stopSchedule()
  stopLogin()
  refreshPromise = null
  authorizePromise = null
  consecutiveFailures = 0
  notifiedAuth = false
  state = emptyState('loading')
}
