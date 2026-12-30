import fs from 'node:fs'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { syncBuiltinESMExports } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { assert, test } from 'orca/testing'
import type { OrcaWorkerApi } from 'orca/worker'
import type { LiveSessionBinding, LiveSessionDiscoverer } from './live-sessions'
import type { OrcaCliClient, OrcaTerminalRecord, OrcaVisualLayout, TerminalSnapshot } from './orca-terminal'
import { createTitleSyncRuntime, type TitleSyncDeps } from './worker'

const SESSION = '11111111-2222-3333-4444-555555555555'
const SESSION_2 = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee'
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

async function waitFor(check: () => boolean, timeoutMs = 2000): Promise<void> {
  const started = Date.now()
  while (!check() && Date.now() - started < timeoutMs) await sleep(10)
  assert.ok(check(), 'condition not met in time')
}

type HostHandler = (method: string, params: unknown) => unknown

type OrcaOptions = {
  settings?: Record<string, unknown> | Error
  storage?: Record<string, unknown> | Error
  storageSetError?: boolean
  host?: HostHandler
  minor?: number
}

function makeOrca(options: OrcaOptions = {}) {
  const state = {
    logs: [] as string[],
    settingsListeners: [] as Array<(change: { key: string }) => void>,
    events: new Map<string, (payload: unknown) => void>(),
    disposables: [] as Array<{ disposed: boolean; dispose(): void }>,
    calls: [] as Array<{ method: string; params: unknown }>,
    storage: {} as Record<string, unknown>,
    settings: {} as Record<string, unknown>
  }
  if (!(options.storage instanceof Error)) Object.assign(state.storage, options.storage ?? {})
  if (!(options.settings instanceof Error)) Object.assign(state.settings, options.settings ?? {})
  const disposable = () => {
    const item = { disposed: false, dispose: () => void (item.disposed = true) }
    state.disposables.push(item)
    return item
  }
  const orca = {
    api: { major: 1, minor: options.minor ?? 10 },
    storage: {
      get: async (key: string) => {
        if (options.storage instanceof Error) throw options.storage
        return state.storage[key] ?? null
      },
      set: async (key: string, value: unknown) => {
        if (options.storageSetError) throw new Error('write failed')
        state.storage[key] = value
      },
      delete: async () => {},
      keys: async () => Object.keys(state.storage),
      onDidChange: () => disposable()
    },
    settings: {
      get: async (key?: string) => {
        if (options.settings instanceof Error) throw options.settings
        if (key) return state.settings[key]
        return state.settings
      },
      set: async () => {},
      onDidChange: (listener: (change: { key: string }) => void) => {
        state.settingsListeners.push(listener)
        return disposable()
      }
    },
    events: {
      on: (event: string, handler: (payload: unknown) => void) => {
        state.events.set(event, handler)
        return disposable()
      }
    },
    host: {
      call: async (method: string, params?: unknown) => {
        state.calls.push({ method, params })
        if (options.host) return options.host(method, params)
        if (method === 'agents.list') return { agents: [] }
        if (method === 'workspace.list') return { workspaces: [] }
        return {}
      }
    },
    log: (message: string) => {
      state.logs.push(message)
    }
  } as unknown as OrcaWorkerApi
  return { orca, state }
}

function makeCli(handler: (worktreeId?: string | null) => TerminalSnapshot | Promise<TerminalSnapshot>) {
  const calls = {
    list: [] as Array<string | null | undefined>,
    renamed: [] as Array<[string, string]>,
    panes: [] as Array<[string, string]>,
    invalidated: 0
  }
  const cli: OrcaCliClient = {
    async listTerminals(worktreeId?: string | null) {
      calls.list.push(worktreeId)
      return handler(worktreeId)
    },
    async renameTab(handle: string, title: string) {
      calls.renamed.push([handle, title])
    },
    async setPaneTitle(handle: string, title: string) {
      calls.panes.push([handle, title])
    },
    invalidateCache() {
      calls.invalidated += 1
    }
  }
  return { cli, calls }
}

function makeDiscoverer(handler: () => LiveSessionBinding[] | Promise<LiveSessionBinding[]>) {
  let count = 0
  const discoverer: LiveSessionDiscoverer = {
    async discover() {
      count += 1
      return handler()
    }
  }
  return { discoverer, count: () => count }
}

function makeCliDir(entries: Array<{ id: string; title: string }>): string {
  const dir = mkdtempSync(join(tmpdir(), 'trae-usage-sync-'))
  writeFileSync(
    join(dir, 'session_index.jsonl'),
    entries.map((entry) => JSON.stringify({ id: entry.id, thread_name: entry.title })).join('\n')
  )
  return dir
}

function terminal(overrides: Partial<OrcaTerminalRecord> = {}): OrcaTerminalRecord {
  return {
    handle: 'term_1',
    ptyId: 'pty_1',
    worktreeId: 'wt::1',
    worktreePath: '/work/repo',
    tabId: 'tab_1',
    leafId: 'leaf_1',
    title: 'Terminal 1',
    paneTitle: null,
    agentIdentity: 'trae',
    ...overrides
  }
}

function snapshot(terminals: OrcaTerminalRecord[], visualLayouts: OrcaVisualLayout[] = []): TerminalSnapshot {
  return { terminals, visualLayouts }
}

function singleLayout(tabId: string, title: string): OrcaVisualLayout[] {
  return [
    {
      root: {
        type: 'group',
        tabs: [
          {
            tabId,
            title,
            panes: { type: 'terminal', leafId: 'leaf_1', paneTitle: null, title: null }
          }
        ]
      }
    }
  ]
}

function splitLayout(tabId: string, leafId: string, tabTitle: string, paneTitle: string | null): OrcaVisualLayout[] {
  return [
    {
      root: {
        type: 'group',
        tabs: [
          {
            tabId,
            title: tabTitle,
            panes: {
              type: 'split',
              first: { type: 'terminal', leafId, paneTitle, title: null },
              second: { type: 'terminal', leafId: 'other-leaf' }
            }
          }
        ]
      }
    }
  ]
}

function baseDeps(cli: OrcaCliClient, cliDir: string, overrides: Partial<TitleSyncDeps> = {}): TitleSyncDeps {
  const discoverer = makeDiscoverer(() => [])
  return {
    cli,
    liveDiscoverer: discoverer.discoverer,
    platform: 'win32',
    lookupOptions: { cliDir },
    startupDelayMs: -1,
    pollIntervalMs: 0,
    enableFileWatchers: false,
    retryDelaysMs: [],
    workspaceDebounceMs: 5,
    watchDebounceMs: 5,
    ...overrides
  }
}

function agentRow(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    terminalId: 'term_1',
    title: 'Agent',
    agent: 'trae',
    state: 'working',
    stateStartedAt: 0,
    sessionId: null,
    ...overrides
  }
}

test('syncs a Trae tab title, saves auto title keys and skips unchanged or manual names', async () => {
  const cliDir = makeCliDir([{ id: SESSION, title: 'Fix bug' }])
  let currentTitle = 'Terminal 1'
  const { cli, calls } = makeCli(() =>
    snapshot([terminal({ title: currentTitle })], singleLayout('tab_1', currentTitle))
  )
  const { orca, state } = makeOrca()
  const runtime = createTitleSyncRuntime(orca, baseDeps(cli, cliDir))
  try {
    const first = await runtime.syncTarget({
      workspaceId: 'wt::1',
      terminalId: 'term_1',
      agent: 'trae',
      sessionId: SESSION
    })
    assert.deepEqual(first, { status: 'updated' })
    assert.deepEqual(calls.renamed, [['term_1', 'Fix bug']])
    assert.ok(state.logs.some((line) => line.includes('renamed tab tab_1')))
    const stored = state.storage['autoTitles.v1'] as Record<string, string>
    assert.deepEqual(stored, {
      'tab:tab_1': 'Fix bug',
      'handle:term_1': 'Fix bug',
      'pty:pty_1': 'Fix bug',
      'tab:pty:pty_1': 'Fix bug'
    })

    currentTitle = 'Fix bug'
    const second = await runtime.syncTarget({
      workspaceId: 'wt::1',
      terminalId: 'term_1',
      agent: 'trae',
      sessionId: SESSION
    })
    assert.deepEqual(second, { status: 'unchanged' })
    assert.equal(calls.renamed.length, 1)

    currentTitle = 'My manual name'
    const manual = await runtime.syncTarget({
      workspaceId: 'wt::1',
      terminalId: 'term_1',
      agent: 'trae',
      sessionId: SESSION
    })
    assert.deepEqual(manual, { status: 'unchanged' })
    assert.equal(calls.renamed.length, 1)

    state.settings.respectManualTitle = false
    const override = await runtime.syncTarget({
      workspaceId: 'wt::1',
      terminalId: 'term_1',
      agent: 'trae',
      sessionId: SESSION
    })
    assert.deepEqual(override, { status: 'updated' })
    assert.deepEqual(calls.renamed.at(-1), ['term_1', 'Fix bug'])
  } finally {
    runtime.cleanup()
    rmSync(cliDir, { recursive: true, force: true })
  }
})

test('uses known session and historical auto titles, last auto titles and terminal layout titles', async () => {
  const cliDir = makeCliDir([
    { id: SESSION, title: 'Old auto title' },
    { id: SESSION, title: 'Current title' },
    { id: SESSION_2, title: 'Another session' }
  ])
  let currentTitle = 'Old auto title | repo'
  let layoutTitle = 'Old auto title'
  const { cli, calls } = makeCli(() =>
    snapshot([terminal({ title: currentTitle })], singleLayout('tab_1', layoutTitle))
  )
  const { orca, state } = makeOrca({
    storage: { 'autoTitles.v1': { 'tab:tab_1': 'Old auto title', 'tab:other': 'Stored other' } }
  })
  const runtime = createTitleSyncRuntime(orca, baseDeps(cli, cliDir))
  try {
    const updated = await runtime.syncTarget({
      workspaceId: 'wt::1',
      terminalId: 'term_1',
      agent: 'trae',
      sessionId: SESSION
    })
    assert.deepEqual(updated, { status: 'updated' })
    assert.deepEqual(calls.renamed.at(-1), ['term_1', 'Current title'])

    // Known session title from another session in the index is safe to overwrite.
    currentTitle = 'Another session'
    layoutTitle = 'Another session'
    const known = await runtime.syncTarget({
      workspaceId: 'wt::1',
      terminalId: 'term_1',
      agent: 'trae',
      sessionId: SESSION
    })
    assert.deepEqual(known, { status: 'updated' })

    // A stored auto title that does not match the current title is not treated as auto-managed.
    currentTitle = 'Manual title'
    layoutTitle = 'Manual title'
    state.storage['autoTitles.v1'] = { 'tab:tab_1': 'Old auto title' }
    const manual = await runtime.syncTarget({
      workspaceId: 'wt::1',
      terminalId: 'term_1',
      agent: 'trae',
      sessionId: SESSION
    })
    assert.deepEqual(manual, { status: 'unchanged' })
  } finally {
    runtime.cleanup()
    rmSync(cliDir, { recursive: true, force: true })
  }
})

test('handles split panes, pane-only and tab-and-pane modes, and missing pty ids', async () => {
  const cliDir = makeCliDir([{ id: SESSION, title: 'Split title' }])
  let layouts = splitLayout('tab_1', 'leaf_1', 'Tab manual', 'Terminal')
  const { cli, calls } = makeCli(() =>
    snapshot([terminal({ ptyId: null, paneTitle: null })], layouts)
  )
  const { orca, state } = makeOrca()
  const runtime = createTitleSyncRuntime(orca, baseDeps(cli, cliDir))
  try {
    const paneOnly = await runtime.syncTarget({
      workspaceId: 'wt::1',
      terminalId: 'term_1',
      agent: 'trae',
      sessionId: SESSION
    })
    assert.deepEqual(paneOnly, { status: 'updated' })
    assert.deepEqual(calls.panes, [['term_1', 'Split title']])
    assert.equal(calls.renamed.length, 0)
    assert.ok(state.logs.some((line) => line.includes('renamed pane leaf_1')))
    const stored = state.storage['autoTitles.v1'] as Record<string, string>
    assert.equal(stored['pane:tab_1:leaf_1'], 'Split title')
    assert.equal(stored['pane-handle:term_1'], 'Split title')
    assert.equal(stored['pane-pty:pty_1'], undefined)

    layouts = splitLayout('tab_1', 'leaf_1', 'Terminal', 'Split title')
    state.settings.splitPaneMode = 'tab-and-pane'
    const both = await runtime.syncTarget({
      workspaceId: 'wt::1',
      terminalId: 'term_1',
      agent: 'trae',
      sessionId: SESSION
    })
    assert.deepEqual(both, { status: 'updated' })
    assert.deepEqual(calls.renamed, [['term_1', 'Split title']])

    layouts = splitLayout('tab_1', 'leaf_1', 'Manual tab', 'Split title')
    const unchangedPane = await runtime.syncTarget({
      workspaceId: 'wt::1',
      terminalId: 'term_1',
      agent: 'trae',
      sessionId: SESSION
    })
    assert.deepEqual(unchangedPane, { status: 'unchanged' })
    assert.equal(calls.renamed.length, 1)

    // Layout pane title is used when the terminal record has no paneTitle.
    layouts = splitLayout('tab_1', 'leaf_1', 'Terminal', 'Terminal')
    const fromLayout = await runtime.syncTarget({
      workspaceId: 'wt::1',
      terminalId: 'term_1',
      agent: 'trae',
      sessionId: SESSION
    })
    assert.deepEqual(fromLayout, { status: 'updated' })
    assert.equal(calls.panes.length, 2)
  } finally {
    runtime.cleanup()
    rmSync(cliDir, { recursive: true, force: true })
  }
})

test('matches live bindings by handle, pane key and tab id, and dedupes scans', async () => {
  const cliDir = makeCliDir([
    { id: SESSION, title: 'Handle title' },
    { id: SESSION_2, title: 'Pane title' }
  ])
  const terminals = [
    terminal({ handle: 'term_a', tabId: 'tab_a', leafId: 'leaf_a', ptyId: null, title: 'Terminal', agentIdentity: null }),
    terminal({ handle: 'term_b', tabId: 'tab_b', leafId: 'leaf_b', ptyId: null, title: 'Pane title', agentIdentity: null }),
    terminal({ handle: 'term_c', tabId: 'tab_c', leafId: 'leaf_c', ptyId: null, title: 'Terminal', agentIdentity: null })
  ]
  const { cli, calls } = makeCli(() => snapshot(terminals))
  const bindings: LiveSessionBinding[] = [
    {
      pid: 1,
      agent: 'trae',
      sessionId: SESSION,
      terminalHandle: 'term_a',
      paneKey: null,
      tabId: 'tab_a',
      worktreeId: 'wt::1',
      source: 'test'
    },
    {
      pid: 2,
      agent: 'trae',
      sessionId: SESSION_2,
      terminalHandle: null,
      paneKey: 'tab_b:leaf_b',
      tabId: 'tab_b',
      worktreeId: 'wt::1',
      source: 'test'
    },
    {
      pid: 3,
      agent: 'trae',
      sessionId: 'missing-session',
      terminalHandle: null,
      paneKey: null,
      tabId: 'tab_c',
      worktreeId: 'wt::1',
      source: 'test'
    }
  ]
  const discoverer = makeDiscoverer(() => bindings)
  const { orca, state } = makeOrca()
  const runtime = createTitleSyncRuntime(
    orca,
    baseDeps(cli, cliDir, { liveDiscoverer: discoverer.discoverer, platform: 'darwin' })
  )
  try {
    const first = await runtime.syncLiveBindings()
    assert.deepEqual(first, { updated: 1, checked: 3 })
    assert.equal(calls.invalidated, 3)
    assert.equal(calls.renamed.length, 1)

    const second = await runtime.syncLiveBindings()
    assert.deepEqual(second, { updated: 0, checked: 1 })

    const forced = await runtime.syncLiveBindings(true, bindings.slice(0, 1))
    assert.equal(forced.checked, 1)

    // Dropping a binding evicts its signature, so it is checked again when it returns.
    const evict = await runtime.syncLiveBindings(false, bindings.slice(0, 1))
    assert.equal(evict.checked, 0)
    const afterEvict = await runtime.syncLiveBindings(false, bindings.slice(0, 2))
    assert.equal(afterEvict.checked, 1)
    assert.equal(discoverer.count(), 2)
    assert.ok(state.logs.length >= 0)

    // Explicit preloaded bindings skip discovery.
    const preloaded = await runtime.syncLiveBindings(false, bindings.slice(0, 1))
    assert.equal(preloaded.checked, 0)
    assert.equal(discoverer.count(), 2)
  } finally {
    runtime.cleanup()
    rmSync(cliDir, { recursive: true, force: true })
  }
})

test('binds sessions from per-terminal Orca titles instead of shared-process live bindings', async () => {
  const cliDir = makeCliDir([
    { id: SESSION, title: 'Old session title' },
    { id: SESSION_2, title: 'New session title' }
  ])
  let currentTitle = 'Terminal 1'
  let layoutTitle = 'Terminal 1'
  let agentTitle = '⠸ Old session title | repo'
  const { cli, calls } = makeCli(() =>
    snapshot([terminal({ title: currentTitle })], singleLayout('tab_1', layoutTitle))
  )
  const host: HostHandler = (method) =>
    method === 'agents.list'
      ? { agents: [agentRow({ terminalId: 'term_1', agent: 'trae', sessionId: null, title: agentTitle })] }
      : {}
  const { orca } = makeOrca({ host })
  const runtime = createTitleSyncRuntime(orca, baseDeps(cli, cliDir))
  try {
    const wrongBinding: LiveSessionBinding = {
      pid: 9,
      agent: 'trae',
      sessionId: SESSION_2,
      terminalHandle: 'term_1',
      paneKey: null,
      tabId: 'tab_1',
      worktreeId: 'wt::1',
      source: 'test'
    }
    // A shared-daemon binding for the new session must not rename the old tab.
    const oldTab = await runtime.syncTarget(
      { workspaceId: 'wt::1', terminalId: 'term_1', sessionId: SESSION_2, forceLiveSession: true },
      [wrongBinding]
    )
    assert.deepEqual(oldTab, { status: 'updated' })
    assert.deepEqual(calls.renamed.at(-1), ['term_1', 'Old session title'])

    currentTitle = '⠙ New session title | repo'
    layoutTitle = '⠴ repo'
    agentTitle = '⠙ New session title | repo'
    const newTab = await runtime.syncTarget({
      workspaceId: 'wt::1',
      terminalId: 'term_1',
      sessionId: SESSION,
      forceLiveSession: true
    })
    assert.deepEqual(newTab, { status: 'updated' })
    assert.deepEqual(calls.renamed.at(-1), ['term_1', 'New session title'])

    // A worktree-only auto title has no hint and keeps the existing binding fallback.
    currentTitle = 'Terminal 1'
    layoutTitle = 'Terminal 1'
    agentTitle = '⠴ repo'
    const fallback = await runtime.syncTarget({
      workspaceId: 'wt::1',
      terminalId: 'term_1',
      sessionId: SESSION_2,
      forceLiveSession: true
    })
    assert.deepEqual(fallback, { status: 'updated' })
    assert.deepEqual(calls.renamed.at(-1), ['term_1', 'New session title'])
  } finally {
    runtime.cleanup()
    rmSync(cliDir, { recursive: true, force: true })
  }
})

test('applies titles carried by agent status events', async () => {
  const cliDir = makeCliDir([{ id: SESSION, title: 'Event title' }])
  const { cli, calls } = makeCli(() =>
    snapshot([terminal({ title: 'Terminal 1' })], singleLayout('tab_1', 'Terminal 1'))
  )
  const { orca, state } = makeOrca()
  const runtime = createTitleSyncRuntime(orca, baseDeps(cli, cliDir))
  try {
    state.events.get('agent.status.changed')!({
      workspaceListId: 'wt::1',
      paneKey: 'tab_1:leaf_1',
      terminalId: 'term_1',
      title: '⠸ Event title | repo',
      state: 'working',
      receivedAt: 0
    })
    await waitFor(() => calls.renamed.length === 1)
    assert.deepEqual(calls.renamed, [['term_1', 'Event title']])
  } finally {
    runtime.cleanup()
    rmSync(cliDir, { recursive: true, force: true })
  }
})

test('live scans handle disabled settings, concurrent scans, missing titles and discover failures', async () => {
  const cliDir = makeCliDir([
    { id: SESSION, title: 'Untitled' },
    { id: SESSION_2, title: 'Valid title' }
  ])
  const { cli } = makeCli(() => snapshot([]))
  const gated = makeDiscoverer(() => [])
  const { orca, state } = makeOrca()
  state.settings.titleSyncEnabled = false
  const runtime = createTitleSyncRuntime(orca, baseDeps(cli, cliDir, { liveDiscoverer: gated.discoverer }))
  try {
    assert.deepEqual(await runtime.syncLiveBindings(), { updated: 0, checked: 0 })
    state.settings.titleSyncEnabled = true

    let release: (() => void) | null = null
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    const blocking = makeDiscoverer(async () => {
      await gate
      return []
    })
    const runtime2 = createTitleSyncRuntime(
      orca,
      baseDeps(cli, cliDir, { liveDiscoverer: blocking.discoverer })
    )
    const pending = runtime2.syncLiveBindings()
    await waitFor(() => blocking.count() === 1)
    assert.deepEqual(await runtime2.syncLiveBindings(), { updated: 0, checked: 0 })
    release!()
    await pending
    runtime2.cleanup()

    const failing = makeDiscoverer(() => {
      throw 'raw failure'
    })
    const runtime3 = createTitleSyncRuntime(
      orca,
      baseDeps(cli, cliDir, { liveDiscoverer: failing.discoverer })
    )
    assert.deepEqual(await runtime3.syncLiveBindings(), { updated: 0, checked: 0 })
    assert.ok(state.logs.some((line) => line.includes('title live scan failed')))
    runtime3.cleanup()
  } finally {
    runtime.cleanup()
    rmSync(cliDir, { recursive: true, force: true })
  }
})

test('reads settings defaults, overrides and errors', async () => {
  const cliDir = makeCliDir([])
  const { cli } = makeCli(() => snapshot([]))
  const { orca, state } = makeOrca()
  const runtime = createTitleSyncRuntime(orca, baseDeps(cli, cliDir))
  try {
    assert.deepEqual(await runtime.syncTarget({ workspaceId: 'wt', terminalId: 'term_1' }), {
      status: 'skipped',
      reason: 'terminal-not-found',
      retry: true
    })

    state.settings.titleSyncEnabled = false
    assert.deepEqual(await runtime.syncTarget({ workspaceId: 'wt', terminalId: 'term_1' }), {
      status: 'skipped',
      reason: 'disabled'
    })

    state.settings.titleSyncEnabled = true
    state.settings.titleMaxLength = 12
    state.settings.respectManualTitle = false
    state.settings.splitPaneMode = 'tab-and-pane'
    assert.equal(
      (await runtime.syncTarget({ workspaceId: 'wt', terminalId: 'term_1' })).status,
      'skipped'
    )

    const failing = makeOrca({ settings: new Error('settings unavailable') })
    const runtime2 = createTitleSyncRuntime(failing.orca, baseDeps(cli, cliDir))
    assert.equal(
      (await runtime2.syncTarget({ workspaceId: 'wt', terminalId: 'term_1' })).status,
      'skipped'
    )
    runtime2.cleanup()
  } finally {
    runtime.cleanup()
    rmSync(cliDir, { recursive: true, force: true })
  }
})

test('resolves host agents and session ids with workspace api versions', async () => {
  const cliDir = makeCliDir([{ id: SESSION, title: 'Host title' }])
  const { cli, calls } = makeCli(() =>
    snapshot([terminal({ agentIdentity: null, title: 'Terminal 1' })])
  )
  const host: HostHandler = (method, params) => {
    if (method === 'agents.list') {
      const row = agentRow({ terminalId: 'term_1', agent: 'trae', sessionId: SESSION })
      return { agents: [row] }
    }
    return {}
  }
  const { orca, state } = makeOrca({ host, minor: 10 })
  const runtime = createTitleSyncRuntime(orca, baseDeps(cli, cliDir))
  try {
    const updated = await runtime.syncTarget({ workspaceId: 'wt::1', terminalId: 'term_1' })
    assert.deepEqual(updated, { status: 'updated' })
    assert.deepEqual(calls.renamed, [['term_1', 'Host title']])
    assert.deepEqual(state.calls.find((call) => call.method === 'agents.list')?.params, { workspaceId: 'wt::1' })

    const older = makeOrca({ host, minor: 9 })
    const runtimeOlder = createTitleSyncRuntime(older.orca, baseDeps(cli, cliDir))
    await runtimeOlder.syncTarget({ workspaceId: 'wt::1', terminalId: 'term_1' })
    assert.equal(older.state.calls.find((call) => call.method === 'agents.list')?.params, undefined)
    runtimeOlder.cleanup()

    const noWorkspace = makeOrca({ host, minor: 10 })
    const { cli: noWsCli } = makeCli(() =>
      snapshot([terminal({ worktreeId: null, agentIdentity: 'trae', title: 'Terminal' })])
    )
    const runtimeNoWs = createTitleSyncRuntime(
      noWorkspace.orca,
      baseDeps(noWsCli, cliDir, { platform: 'win32' })
    )
    await runtimeNoWs.syncTarget({
      workspaceId: null,
      terminalId: 'term_1',
      agent: 'trae',
      sessionId: SESSION
    })
    assert.equal(noWorkspace.state.calls.find((call) => call.method === 'agents.list')?.params, undefined)
    runtimeNoWs.cleanup()

    // Host rows without an agent or session fall back to nulls.
    const blank = makeOrca({
      host: (method) => (method === 'agents.list' ? { agents: [agentRow({ agent: null, sessionId: null })] } : {}),
      minor: 10
    })
    const runtimeBlank = createTitleSyncRuntime(blank.orca, baseDeps(cli, cliDir))
    assert.equal(
      (await runtimeBlank.syncTarget({ workspaceId: 'wt::1', terminalId: 'term_1' })).status,
      'skipped'
    )
    runtimeBlank.cleanup()

    // agents.list failure is ignored.
    const failing = makeOrca({
      host: () => {
        throw new Error('no agents')
      },
      minor: 10
    })
    const runtimeFailing = createTitleSyncRuntime(failing.orca, baseDeps(cli, cliDir))
    assert.equal(
      (await runtimeFailing.syncTarget({ workspaceId: 'wt::1', terminalId: 'term_1', agent: 'trae' })).status,
      'skipped'
    )
    runtimeFailing.cleanup()
  } finally {
    runtime.cleanup()
    rmSync(cliDir, { recursive: true, force: true })
  }
})

test('prefers host session ids for live bindings and falls back to live bindings', async () => {
  const cliDir = makeCliDir([
    { id: SESSION, title: 'Host session title' },
    { id: SESSION_2, title: 'Live session title' }
  ])
  const { cli, calls } = makeCli(() =>
    snapshot([terminal({ agentIdentity: null, title: 'Terminal 1', ptyId: null })])
  )
  const binding: LiveSessionBinding = {
    pid: 9,
    agent: 'trae',
    sessionId: SESSION_2,
    terminalHandle: 'term_1',
    paneKey: null,
    tabId: 'tab_1',
    worktreeId: 'wt::1',
    source: 'test'
  }
  let hostSession: string | null = SESSION
  const host: HostHandler = (method) =>
    method === 'agents.list'
      ? { agents: [agentRow({ terminalId: 'term_1', agent: 'trae', sessionId: hostSession })] }
      : {}
  const { orca } = makeOrca({ host })
  const runtime = createTitleSyncRuntime(orca, baseDeps(cli, cliDir))
  try {
    const live = await runtime.syncTarget(
      {
        workspaceId: 'wt::1',
        terminalId: 'term_1',
        sessionId: SESSION_2,
        forceLiveSession: true
      },
      [binding]
    )
    assert.deepEqual(live, { status: 'updated' })
    assert.deepEqual(calls.renamed.at(-1), ['term_1', 'Host session title'])

    hostSession = null
    const fallback = await runtime.syncTarget(
      { workspaceId: 'wt::1', terminalId: 'term_1' },
      [binding]
    )
    assert.deepEqual(fallback, { status: 'updated' })
    assert.deepEqual(calls.renamed.at(-1), ['term_1', 'Live session title'])

    const discoverer = makeDiscoverer(() => [binding])
    const runtime2 = createTitleSyncRuntime(
      orca,
      baseDeps(cli, cliDir, { liveDiscoverer: discoverer.discoverer })
    )
    const fromDiscoverer = await runtime2.syncTarget({ workspaceId: 'wt::1', terminalId: 'term_1' })
    assert.deepEqual(fromDiscoverer, { status: 'updated' })
    assert.equal(discoverer.count(), 1)

    const unmatched = makeDiscoverer(() => [
      {
        ...binding,
        terminalHandle: 'other',
        paneKey: 'other:other',
        tabId: 'other'
      }
    ])
    const runtime3 = createTitleSyncRuntime(
      orca,
      baseDeps(cli, cliDir, { liveDiscoverer: unmatched.discoverer })
    )
    const noMatch = await runtime3.syncTarget({ workspaceId: 'wt::1', terminalId: 'term_1' })
    assert.deepEqual(noMatch, { status: 'skipped', reason: 'title-not-ready', retry: true })
    runtime2.cleanup()
    runtime3.cleanup()
  } finally {
    runtime.cleanup()
    rmSync(cliDir, { recursive: true, force: true })
  }
})

test('reports skipped targets for non-Trae agents, missing titles and manual placeholders', async () => {
  const cliDir = makeCliDir([
    { id: SESSION, title: 'Untitled' },
    { id: SESSION_2, title: 'Fine title' }
  ])
  const { cli } = makeCli(() => snapshot([terminal({ agentIdentity: 'claude' })]))
  const { orca, state } = makeOrca()
  const runtime = createTitleSyncRuntime(orca, baseDeps(cli, cliDir))
  try {
    assert.deepEqual(
      await runtime.syncTarget({ workspaceId: 'wt::1', terminalId: 'term_1', sessionId: SESSION }),
      { status: 'skipped', reason: 'not-trae' }
    )

    const { cli: traeCli } = makeCli(() =>
      snapshot([terminal({ agentIdentity: 'trae', title: 'Terminal 1' })])
    )
    const runtime2 = createTitleSyncRuntime(orca, baseDeps(traeCli, cliDir))
    assert.deepEqual(
      await runtime2.syncTarget({ workspaceId: 'wt::1', terminalId: 'term_1', sessionId: SESSION }),
      { status: 'skipped', reason: 'title-not-ready', retry: true }
    )
    assert.deepEqual(
      await runtime2.syncTarget({ workspaceId: 'wt::1', terminalId: 'term_1', sessionId: 'missing' }),
      { status: 'skipped', reason: 'title-not-ready', retry: true }
    )
    assert.deepEqual(
      await runtime2.syncTarget({ workspaceId: null, terminalId: 'missing', sessionId: SESSION_2 }),
      { status: 'skipped', reason: 'terminal-not-found', retry: true }
    )
    runtime2.cleanup()
    assert.ok(state.logs.length >= 0)
  } finally {
    runtime.cleanup()
    rmSync(cliDir, { recursive: true, force: true })
  }
})

test('falls back to an unscoped terminal listing and handles in-flight dedupe and errors', async () => {
  const cliDir = makeCliDir([{ id: SESSION, title: 'Unscoped title' }])
  const { cli, calls } = makeCli((worktreeId) =>
    worktreeId === 'wt::1'
      ? snapshot([])
      : snapshot([terminal({ handle: 'term_1', tabId: 'tab_1', leafId: 'leaf_1', title: 'Terminal' })])
  )
  const { orca, state } = makeOrca()
  const runtime = createTitleSyncRuntime(orca, baseDeps(cli, cliDir))
  try {
    const updated = await runtime.syncTarget({
      workspaceId: 'wt::1',
      terminalId: 'term_1',
      agent: 'trae',
      sessionId: SESSION
    })
    assert.deepEqual(updated, { status: 'updated' })
    assert.deepEqual(calls.list, ['wt::1', null])

    // Terminal-not-found for a workspace-less target.
    const missing = await runtime.syncTarget({ workspaceId: null, sessionId: SESSION })
    assert.deepEqual(missing, { status: 'skipped', reason: 'terminal-not-found', retry: true })

    // Errors are logged and retried.
    ;(cli as unknown as { renameTab: () => Promise<void> }).renameTab = async () => {
      throw 'raw failure'
    }
    const failed = await runtime.syncTarget({
      workspaceId: 'wt::1',
      terminalId: 'term_1',
      agent: 'trae',
      sessionId: SESSION
    })
    assert.deepEqual(failed, { status: 'skipped', reason: 'error', retry: true })
    assert.ok(state.logs.some((line) => line.includes('title sync failed: unknown error')))
  } finally {
    runtime.cleanup()
    rmSync(cliDir, { recursive: true, force: true })
  }

  // Concurrent syncs for the same target are deduped.
  let release: (() => void) | null = null
  const gate = new Promise<void>((resolve) => {
    release = resolve
  })
  let listCalls = 0
  const gated = makeCli(async () => {
    listCalls += 1
    await gate
    return snapshot([])
  })
  const { orca: orca2 } = makeOrca()
  const runtime2 = createTitleSyncRuntime(orca2, baseDeps(gated.cli, cliDir))
  const first = runtime2.syncTarget({ workspaceId: 'wt::1', terminalId: 'term_1', sessionId: SESSION })
  await waitFor(() => listCalls === 1)
  const second = await runtime2.syncTarget({
    workspaceId: 'wt::1',
    terminalId: 'term_1',
    sessionId: SESSION
  })
  assert.deepEqual(second, { status: 'skipped', reason: 'in-flight' })
  release!()
  await first
  runtime2.cleanup()
  rmSync(cliDir, { recursive: true, force: true })
})

test('parses stored auto titles defensively, prunes old entries and ignores storage failures', async () => {
  const cliDir = makeCliDir([{ id: SESSION, title: 'Stored title' }])
  const cases: Array<{ value: unknown; expectedKeys: string[] }> = [
    { value: 'bad', expectedKeys: ['tab:tab_1'] },
    { value: [], expectedKeys: ['tab:tab_1'] },
    { value: { empty: '', bad: 1, good: 'ok' }, expectedKeys: ['good', 'tab:tab_1'] }
  ]
  for (const item of cases) {
    const { cli } = makeCli(() => snapshot([terminal({ title: 'Terminal', ptyId: null })]))
    const { orca, state } = makeOrca({ storage: { 'autoTitles.v1': item.value as never } })
    const runtime = createTitleSyncRuntime(orca, baseDeps(cli, cliDir))
    const result = await runtime.syncTarget({
      workspaceId: 'wt::1',
      terminalId: 'term_1',
      agent: 'trae',
      sessionId: SESSION
    })
    assert.deepEqual(result, { status: 'updated' })
    const stored = state.storage['autoTitles.v1'] as Record<string, string>
    for (const key of item.expectedKeys) assert.ok(key in stored)
    assert.equal(stored.bad, undefined)
    runtime.cleanup()
  }

  const big: Record<string, string> = {}
  for (let i = 0; i < 601; i++) big[`key-${i}`] = `Title ${i}`
  const { cli } = makeCli(() => snapshot([terminal({ title: 'Terminal', ptyId: null })]))
  const { orca, state } = makeOrca({ storage: { 'autoTitles.v1': big } })
  const runtime = createTitleSyncRuntime(orca, baseDeps(cli, cliDir))
  await runtime.syncTarget({
    workspaceId: 'wt::1',
    terminalId: 'term_1',
    agent: 'trae',
    sessionId: SESSION
  })
  const pruned = state.storage['autoTitles.v1'] as Record<string, string>
  assert.equal(Object.keys(pruned).length, 600)
  assert.equal('key-0' in pruned, false)
  assert.equal(pruned['tab:tab_1'], 'Stored title')
  runtime.cleanup()

  const writeFail = makeOrca({ storageSetError: true })
  const { cli: writeCli } = makeCli(() => snapshot([terminal({ title: 'Terminal' })]))
  const runtimeWrite = createTitleSyncRuntime(writeFail.orca, baseDeps(writeCli, cliDir))
  assert.equal(
    (
      await runtimeWrite.syncTarget({
        workspaceId: 'wt::1',
        terminalId: 'term_1',
        agent: 'trae',
        sessionId: SESSION
      })
    ).status,
    'updated'
  )
  assert.ok(writeFail.state.logs.includes('auto title storage write failed'))
  runtimeWrite.cleanup()

  const readFail = makeOrca({ storage: new Error('storage unavailable') })
  const { cli: readCli } = makeCli(() => snapshot([terminal({ title: 'Terminal' })]))
  const runtimeRead = createTitleSyncRuntime(readFail.orca, baseDeps(readCli, cliDir))
  assert.equal(
    (
      await runtimeRead.syncTarget({
        workspaceId: 'wt::1',
        terminalId: 'term_1',
        agent: 'trae',
        sessionId: SESSION
      })
    ).status,
    'updated'
  )
  runtimeRead.cleanup()
  rmSync(cliDir, { recursive: true, force: true })
})

test('syncs workspaces through agents.list with api version differences and error handling', async () => {
  const cliDir = makeCliDir([{ id: SESSION, title: 'Workspace title' }])
  const { cli, calls } = makeCli(() =>
    snapshot([terminal({ title: 'Terminal', ptyId: null })])
  )
  const host: HostHandler = (method) =>
    method === 'agents.list'
      ? {
          agents: [
            agentRow({ terminalId: null, sessionId: null }),
            agentRow({ terminalId: 'term_1', sessionId: null, agent: 'trae' }),
            agentRow({ terminalId: 'term_1', sessionId: SESSION, agent: 'trae' })
          ]
        }
      : {}
  const { orca, state } = makeOrca({ host, minor: 10 })
  const discoverer = makeDiscoverer(() => [])
  const runtime = createTitleSyncRuntime(
    orca,
    baseDeps(cli, cliDir, { liveDiscoverer: discoverer.discoverer })
  )
  try {
    const result = await runtime.syncWorkspace('wt::1')
    assert.deepEqual(result, { updated: 1, checked: 2 })
    assert.deepEqual(state.calls.find((call) => call.method === 'agents.list')?.params, {
      workspaceId: 'wt::1'
    })
    assert.equal(discoverer.count(), 1)

    const preloaded = await runtime.syncWorkspace('wt::1', [])
    assert.deepEqual(preloaded, { updated: 1, checked: 2 })
    assert.equal(discoverer.count(), 1)

    const older = makeOrca({ host, minor: 9 })
    const runtimeOlder = createTitleSyncRuntime(older.orca, baseDeps(cli, cliDir))
    await runtimeOlder.syncWorkspace('wt::1', [])
    assert.equal(older.state.calls.find((call) => call.method === 'agents.list')?.params, undefined)
    runtimeOlder.cleanup()

    const failing = makeOrca({
      host: () => {
        throw new Error('agents unavailable')
      }
    })
    const runtimeFailing = createTitleSyncRuntime(failing.orca, baseDeps(cli, cliDir))
    assert.deepEqual(await runtimeFailing.syncWorkspace('wt::1', []), { updated: 0, checked: 0 })
    assert.ok(failing.state.logs.some((line) => line.includes('title workspace sync skipped')))
    runtimeFailing.cleanup()

    state.settings.titleSyncEnabled = false
    assert.deepEqual(await runtime.syncWorkspace('wt::1'), { updated: 0, checked: 0 })
    assert.equal(calls.list.length > 0, true)
  } finally {
    runtime.cleanup()
    rmSync(cliDir, { recursive: true, force: true })
  }
})

test('syncs all workspaces on posix and Windows, skipping empty workspaces', async () => {
  const cliDir = makeCliDir([{ id: SESSION, title: 'All title' }])
  const { cli, calls } = makeCli(() =>
    snapshot([terminal({ title: 'Terminal', ptyId: null })])
  )
  const host: HostHandler = (method) => {
    if (method === 'workspace.list') {
      return {
        workspaces: [
          { id: 'ws-empty', status: { terminalCount: 0 } },
          { id: 'ws-default' },
          { id: 'ws-active', status: { terminalCount: 2 } }
        ]
      }
    }
    if (method === 'agents.list') {
      return { agents: [agentRow({ terminalId: 'term_1', sessionId: SESSION, agent: 'trae' })] }
    }
    return {}
  }
  const binding: LiveSessionBinding = {
    pid: 1,
    agent: 'trae',
    sessionId: SESSION,
    terminalHandle: 'term_1',
    paneKey: null,
    tabId: 'tab_1',
    worktreeId: 'wt::1',
    source: 'test'
  }
  const winDiscoverer = makeDiscoverer(() => [binding])
  const { orca, state } = makeOrca({ host })
  const runtimeWin = createTitleSyncRuntime(
    orca,
    baseDeps(cli, cliDir, { platform: 'win32', liveDiscoverer: winDiscoverer.discoverer })
  )
  try {
    const summary = await runtimeWin.syncAllWorkspaces()
    assert.equal(summary.workspaces, 2)
    assert.equal(summary.checked, 2)
    assert.equal(summary.updated, 2)
    assert.equal(winDiscoverer.count(), 0)
    assert.deepEqual(state.calls.find((call) => call.method === 'workspace.list')?.params, {
      includeStatus: true
    })
  } finally {
    runtimeWin.cleanup()
  }

  const posixDiscoverer = makeDiscoverer(() => [binding])
  const { orca: posixOrca } = makeOrca({ host })
  const runtimePosix = createTitleSyncRuntime(
    posixOrca,
    baseDeps(cli, cliDir, { platform: 'darwin', liveDiscoverer: posixDiscoverer.discoverer })
  )
  try {
    const summary = await runtimePosix.syncAllWorkspaces()
    assert.equal(posixDiscoverer.count(), 1)
    assert.ok(summary.updated >= 1)
    assert.ok(calls.invalidated >= 1)
  } finally {
    runtimePosix.cleanup()
  }

  const failingDiscoverer = makeDiscoverer(() => {
    throw new Error('discover failed')
  })
  const { orca: failingOrca, state: failingState } = makeOrca({ host })
  const runtimeFailing = createTitleSyncRuntime(
    failingOrca,
    baseDeps(cli, cliDir, { platform: 'darwin', liveDiscoverer: failingDiscoverer.discoverer })
  )
  assert.deepEqual(await runtimeFailing.syncAllWorkspaces(), { updated: 0, checked: 0, workspaces: 0 })
  assert.ok(failingState.logs.some((line) => line.includes('title sync failed')))
  runtimeFailing.cleanup()

  const disabled = makeOrca({ settings: { titleSyncEnabled: false } })
  const runtimeDisabled = createTitleSyncRuntime(disabled.orca, baseDeps(cli, cliDir))
  assert.deepEqual(await runtimeDisabled.syncAllWorkspaces(), { updated: 0, checked: 0, workspaces: 0 })
  runtimeDisabled.cleanup()
  rmSync(cliDir, { recursive: true, force: true })
})

test('wires events, retries and settings changes', async () => {
  const cliDir = makeCliDir([{ id: SESSION, title: 'Event title' }])
  let listCount = 0
  const { cli, calls } = makeCli(() => {
    listCount += 1
    return snapshot([])
  })
  const { orca, state } = makeOrca()
  const runtime = createTitleSyncRuntime(
    orca,
    baseDeps(cli, cliDir, {
      retryDelaysMs: [],
      workspaceDebounceMs: 10
    })
  )
  try {
    const agentEvent = state.events.get('agent.status.changed')!
    agentEvent({
      workspaceListId: 'ws-list',
      workspaceId: 'ws-id',
      paneKey: 'pane',
      terminalId: 'term_1',
      sessionId: SESSION
    })
    await waitFor(() => listCount >= 2)
    assert.deepEqual(calls.list.slice(-2), ['ws-list', null])
    await sleep(20)
    assert.equal(listCount, 2)

    agentEvent({
      workspaceId: 'ws-id',
      paneKey: 'pane-2',
      state: 'done',
      receivedAt: 0
    })
    await waitFor(() => listCount >= 4)
    assert.deepEqual(calls.list.slice(-2), ['ws-id', null])

    agentEvent({ workspaceId: null, paneKey: 'pane-3', state: 'done', receivedAt: 0 })
    await waitFor(() => listCount >= 5)
    assert.equal(calls.list.at(-1), null)

    // Retry attempts stop after the configured delays.
    const retryLimitOrca = makeOrca()
    const retryLimit = createTitleSyncRuntime(
      retryLimitOrca.orca,
      baseDeps(cli, cliDir, { retryDelaysMs: [10] })
    )
    const retryLimitEvent = retryLimitOrca.state.events.get('agent.status.changed')!
    const beforeLimit = listCount
    retryLimitEvent({ workspaceId: 'ws', paneKey: 'pane', terminalId: 'term_limit', state: 'working', receivedAt: 0 })
    await waitFor(() => listCount >= beforeLimit + 4)
    await sleep(40)
    assert.equal(listCount, beforeLimit + 4)
    retryLimit.cleanup()

    // Triggering the same key again clears the pending retry timer.
    const retryOrca = makeOrca()
    const retryRuntime = createTitleSyncRuntime(
      retryOrca.orca,
      baseDeps(cli, cliDir, { retryDelaysMs: [50] })
    )
    const retryEvent = retryOrca.state.events.get('agent.status.changed')!
    const before = listCount
    retryEvent({ workspaceId: 'ws', paneKey: 'pane', terminalId: 'term_r', state: 'working', receivedAt: 0 })
    await waitFor(() => listCount >= before + 2)
    retryEvent({ workspaceId: 'ws', paneKey: 'pane', terminalId: 'term_r', state: 'working', receivedAt: 0 })
    await waitFor(() => listCount >= before + 4)
    retryRuntime.cleanup()
    await sleep(120)
    assert.equal(listCount, before + 4)

    const workspaceEvent = state.events.get('workspace.changed')!
    const agentsBefore = state.calls.filter((call) => call.method === 'agents.list').length
    workspaceEvent({ context: null })
    workspaceEvent({ context: { branch: 'main', displayName: 'x', terminals: [] } })
    workspaceEvent({ context: { workspaceId: 'ws-1', branch: 'main', displayName: 'x', terminals: [] } })
    workspaceEvent({ context: { workspaceId: 'ws-1', branch: 'main', displayName: 'x', terminals: [] } })
    workspaceEvent({ context: { workspaceId: 'ws-2', branch: 'main', displayName: 'x', terminals: [] } })
    await waitFor(
      () => state.calls.filter((call) => call.method === 'agents.list').length >= agentsBefore + 2
    )

    let workspacesBefore = state.calls.filter((call) => call.method === 'workspace.list').length
    for (const listener of state.settingsListeners) listener({ key: 'other' })
    await sleep(10)
    assert.equal(
      state.calls.filter((call) => call.method === 'workspace.list').length,
      workspacesBefore
    )
    for (const key of ['titleSyncEnabled', 'titleMaxLength', 'respectManualTitle', 'splitPaneMode']) {
      workspacesBefore = state.calls.filter((call) => call.method === 'workspace.list').length
      for (const listener of state.settingsListeners) listener({ key })
      await waitFor(
        () =>
          state.calls.filter((call) => call.method === 'workspace.list').length > workspacesBefore
      )
    }

    runtime.cleanup()
    const afterCleanup = listCount
    agentEvent({ workspaceId: 'ws', paneKey: 'pane', state: 'done', receivedAt: 0 })
    await sleep(10)
    assert.equal(listCount, afterCleanup)
    assert.ok(state.disposables.every((item) => item.disposed))
  } finally {
    runtime.cleanup()
    rmSync(cliDir, { recursive: true, force: true })
  }
})

test('watches the Trae CLI directory and cleans up timers and watchers', async () => {
  const cliDir = makeCliDir([{ id: SESSION, title: 'Watch title' }])
  const { cli } = makeCli(() => snapshot([]))
  const realExistsSync = fs.existsSync
  const realWatch = fs.watch
  const watchers: Array<{
    handler: (() => void) | null
    errorHandler: (() => void) | null
    closed: boolean
    closeThrows: boolean
  }> = []
  let watchThrows = false
  const { orca, state } = makeOrca()
  try {
    ;(fs as unknown as { existsSync: unknown }).existsSync = (path: string) =>
      path === cliDir ? true : realExistsSync(path)
    ;(fs as unknown as { watch: unknown }).watch = (_path: string, _options: unknown, handler: () => void) => {
      if (watchThrows) throw new Error('watch failed')
      const record = {
        handler,
        errorHandler: null as (() => void) | null,
        closed: false,
        closeThrows: watchers.length === 0
      }
      watchers.push(record)
      return {
        on: (event: string, listener: () => void) => {
          if (event === 'error') record.errorHandler = listener
        },
        close: () => {
          record.closed = true
          if (record.closeThrows) throw new Error('close failed')
        }
      }
    }
    syncBuiltinESMExports()

    const runtime = createTitleSyncRuntime(orca, baseDeps(cli, cliDir, { enableFileWatchers: true }))
    assert.equal(watchers.length, 1)
    watchers[0]!.errorHandler!()
    const workspacesBefore = state.calls.filter((call) => call.method === 'workspace.list').length
    watchers[0]!.handler!()
    watchers[0]!.handler!()
    await waitFor(
      () => state.calls.filter((call) => call.method === 'workspace.list').length > workspacesBefore
    )

    // Debounce timer pending when cleanup runs is cleared, and a throwing watcher close is ignored.
    const runtime2 = createTitleSyncRuntime(orca, baseDeps(cli, cliDir, { enableFileWatchers: true }))
    watchers[1]!.handler!()
    runtime2.cleanup()
    assert.equal(watchers[1]!.closed, true)
    await sleep(20)

    // Trigger after cleanup is ignored.
    watchers[1]!.handler!()

    watchThrows = true
    const runtime3 = createTitleSyncRuntime(orca, baseDeps(cli, cliDir, { enableFileWatchers: true }))
    runtime3.cleanup()

    watchThrows = false
    ;(fs as unknown as { existsSync: unknown }).existsSync = () => false
    syncBuiltinESMExports()
    const runtime4 = createTitleSyncRuntime(orca, baseDeps(cli, cliDir, { enableFileWatchers: true }))
    runtime4.cleanup()

    ;(fs as unknown as { existsSync: unknown }).existsSync = realExistsSync
    syncBuiltinESMExports()
    const runtime5 = createTitleSyncRuntime(orca, baseDeps(cli, cliDir, { enableFileWatchers: false }))
    runtime5.cleanup()

    runtime.cleanup()
  } finally {
    ;(fs as unknown as { existsSync: unknown }).existsSync = realExistsSync
    ;(fs as unknown as { watch: unknown }).watch = realWatch
    syncBuiltinESMExports()
    rmSync(cliDir, { recursive: true, force: true })
  }
})

test('cleans up startup and poll timers and marks disposed runtimes', async () => {
  const cliDir = makeCliDir([])
  const { cli } = makeCli(() => snapshot([]))
  const discoverer = makeDiscoverer(() => [])

  // Startup timer pending when cleanup runs.
  const pendingStartup = makeOrca()
  const runtimePending = createTitleSyncRuntime(
    pendingStartup.orca,
    baseDeps(cli, cliDir, {
      platform: 'darwin',
      startupDelayMs: 20,
      pollIntervalMs: 15,
      liveDiscoverer: discoverer.discoverer
    })
  )
  runtimePending.cleanup()
  await sleep(80)
  assert.equal(pendingStartup.state.calls.filter((call) => call.method === 'workspace.list').length, 0)
  assert.equal(discoverer.count(), 0)
  assert.deepEqual(await runtimePending.syncTarget({ workspaceId: null }), {
    status: 'skipped',
    reason: 'disposed'
  })
  assert.deepEqual(await runtimePending.syncLiveBindings(), { updated: 0, checked: 0 })
  assert.deepEqual(await runtimePending.syncWorkspace('wt'), { updated: 0, checked: 0 })
  assert.deepEqual(await runtimePending.syncAllWorkspaces(), { updated: 0, checked: 0, workspaces: 0 })

  // Startup and poll timers fire, then cleanup with no pending timers.
  const live = makeOrca()
  const runtimeLive = createTitleSyncRuntime(
    live.orca,
    baseDeps(cli, cliDir, {
      platform: 'darwin',
      startupDelayMs: 5,
      pollIntervalMs: 10,
      liveDiscoverer: discoverer.discoverer
    })
  )
  await waitFor(() => live.state.calls.some((call) => call.method === 'workspace.list'))
  await waitFor(() => discoverer.count() >= 1)
  runtimeLive.cleanup()

  // Startup disabled and polling disabled.
  const disabledTimers = makeOrca()
  const runtimeNoTimers = createTitleSyncRuntime(
    disabledTimers.orca,
    baseDeps(cli, cliDir, { platform: 'darwin', startupDelayMs: -1, pollIntervalMs: 0 })
  )
  runtimeNoTimers.cleanup()

  // Workspace debounce timer pending at cleanup.
  const workspacePending = makeOrca()
  const runtimeWorkspace = createTitleSyncRuntime(
    workspacePending.orca,
    baseDeps(cli, cliDir, { workspaceDebounceMs: 20 })
  )
  workspacePending.state.events.get('workspace.changed')!({
    context: { workspaceId: 'ws', branch: 'main', displayName: 'x', terminals: [] }
  })
  runtimeWorkspace.cleanup()
  await sleep(80)
  assert.equal(
    workspacePending.state.calls.filter((call) => call.method === 'agents.list').length,
    0
  )
  rmSync(cliDir, { recursive: true, force: true })
})
