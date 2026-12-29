// Portions adapted from ZL-Liu713/orca-terminal-session-title (MIT, Copyright (c) 2026 ZL-Liu713).
import { execFile } from 'node:child_process'
import { accessSync, constants } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'

export type OrcaTerminalRecord = {
  handle: string
  ptyId?: string | null
  worktreeId?: string | null
  worktreePath?: string | null
  tabId: string
  leafId: string
  title?: string | null
  paneTitle?: string | null
  agentIdentity?: string | null
  connected?: boolean
}

export type OrcaVisualNode =
  | {
      type: 'split'
      first?: OrcaVisualNode
      second?: OrcaVisualNode
    }
  | {
      type: 'group'
      tabs?: OrcaVisualTab[]
    }
  | {
      type: 'terminal'
      handle?: string
      tabId?: string
      leafId?: string
      title?: string | null
      paneTitle?: string | null
    }

export type OrcaVisualTab = {
  tabId: string
  title?: string | null
  panes?: OrcaVisualNode
}

export type OrcaVisualLayout = {
  worktreeId?: string
  root?: OrcaVisualNode
}

export type TerminalSnapshot = {
  terminals: OrcaTerminalRecord[]
  visualLayouts: OrcaVisualLayout[]
}

export type TabLayoutInfo = {
  tabTitle: string | null
  paneCount: number
  paneTitle: string | null
}

export type OrcaCliClient = {
  listTerminals(worktreeId?: string | null): Promise<TerminalSnapshot>
  renameTab(handle: string, title: string): Promise<void>
  setPaneTitle(handle: string, title: string): Promise<void>
  invalidateCache(): void
}

function isExecutable(filePath: string): boolean {
  try {
    accessSync(filePath, constants.X_OK)
    return true
  } catch {
    return false
  }
}

export type OrcaBinaryOptions = {
  env?: NodeJS.ProcessEnv
  homeDir?: string
  execPath?: string
  cwd?: string
  isExecutable?: (filePath: string) => boolean
}

export function resolveOrcaBinary(
  platform: NodeJS.Platform = process.platform,
  options: OrcaBinaryOptions = {}
): string {
  const env = options.env ?? process.env
  const home = options.homeDir ?? homedir()
  const isWin = platform === 'win32'
  const isLinux = platform === 'linux'
  const exeName = isWin ? 'orca.exe' : isLinux ? 'orca-ide' : 'orca'
  const execPath = options.execPath ?? process.execPath
  const cwd = options.cwd ?? process.cwd()
  const candidates: Array<string | undefined> = [
    env.ORCA_CLI_COMMAND,
    env.ORCA_CLI_BIN_DIR ? join(env.ORCA_CLI_BIN_DIR, isWin ? 'orca.exe' : 'orca') : undefined,
    env.ORCA_CLI_BIN_DIR ? join(env.ORCA_CLI_BIN_DIR, exeName) : undefined,
    ...(isWin
      ? [
          env.LOCALAPPDATA ? join(env.LOCALAPPDATA, 'Programs', 'orca', 'resources', 'bin', 'orca.exe') : undefined,
          join(dirname(execPath), 'resources', 'bin', 'orca.exe'),
          join(cwd, 'resources', 'bin', 'orca.exe')
        ]
      : isLinux
        ? [
            join(home, '.orca', 'cli', 'bin', 'orca'),
            '/usr/local/bin/orca-ide',
            '/usr/bin/orca-ide',
            '/usr/local/bin/orca'
          ]
        : [
            '/Applications/Orca.app/Contents/Resources/bin/orca',
            join(home, '.orca', 'cli', 'bin', 'orca'),
            '/usr/local/bin/orca',
            '/opt/homebrew/bin/orca'
          ])
  ]

  const check = options.isExecutable ?? isExecutable
  for (const candidate of candidates) {
    if (candidate && check(candidate)) return candidate
  }
  return exeName
}

function countTerminalLeaves(node: OrcaVisualNode | undefined): {
  count: number
  paneTitleByLeaf: Map<string, string | null>
} {
  const paneTitleByLeaf = new Map<string, string | null>()
  let count = 0

  const visit = (current: OrcaVisualNode | undefined): void => {
    if (!current) return
    if (current.type === 'terminal') {
      count += 1
      if (current.leafId) {
        paneTitleByLeaf.set(current.leafId, current.paneTitle ?? current.title ?? null)
      }
      return
    }
    if (current.type === 'split') {
      visit(current.first)
      visit(current.second)
      return
    }
    if (current.type === 'group' && Array.isArray(current.tabs)) {
      for (const tab of current.tabs) {
        visit(tab.panes)
      }
    }
  }

  visit(node)
  return { count, paneTitleByLeaf }
}

export function inspectTabLayout(
  visualLayouts: readonly OrcaVisualLayout[],
  tabId: string,
  leafId: string
): TabLayoutInfo | null {
  const findTab = (node: OrcaVisualNode | undefined): OrcaVisualTab | null => {
    if (!node) return null
    if (node.type === 'group' && Array.isArray(node.tabs)) {
      for (const tab of node.tabs) {
        if (tab.tabId === tabId) return tab
      }
      return null
    }
    if (node.type === 'split') {
      return findTab(node.first) ?? findTab(node.second)
    }
    return null
  }

  for (const layout of visualLayouts) {
    const tab = findTab(layout.root)
    if (!tab) continue
    const { count, paneTitleByLeaf } = countTerminalLeaves(tab.panes)
    return {
      tabTitle: tab.title ?? null,
      paneCount: Math.max(1, count),
      paneTitle: paneTitleByLeaf.get(leafId) ?? null
    }
  }
  return null
}

export function findTerminalRecord(
  terminals: readonly OrcaTerminalRecord[],
  ref: { paneKey?: string | null; terminalId?: string | null }
): OrcaTerminalRecord | null {
  if (ref.paneKey) {
    const byPaneKey = terminals.find((terminal) => `${terminal.tabId}:${terminal.leafId}` === ref.paneKey)
    if (byPaneKey) return byPaneKey
  }
  if (ref.terminalId) {
    const byId = terminals.find(
      (terminal) =>
        terminal.handle === ref.terminalId ||
        terminal.ptyId === ref.terminalId ||
        terminal.leafId === ref.terminalId
    )
    if (byId) return byId
  }
  return null
}

function execFileText(binary: string, args: string[]): Promise<string> {
  const childEnv = { ...process.env }
  delete childEnv.ELECTRON_RUN_AS_NODE
  return new Promise((resolve, reject) => {
    execFile(
      binary,
      args,
      { timeout: 8000, maxBuffer: 4 * 1024 * 1024, env: childEnv },
      (error, stdout) => {
        if (error) reject(error)
        else resolve(String(stdout))
      }
    )
  })
}

export function createOrcaCliClient(binary = resolveOrcaBinary()): OrcaCliClient {
  const cache = new Map<string, { expiresAt: number; snapshot: TerminalSnapshot }>()

  async function runJson<T>(args: string[]): Promise<T> {
    const stdout = await execFileText(binary, args)
    const parsed = JSON.parse(stdout) as { ok?: boolean; result?: T; error?: { message?: string } }
    if (!parsed.ok || !parsed.result) {
      throw new Error(parsed.error?.message ?? `orca ${args.join(' ')} returned ok=false`)
    }
    return parsed.result
  }

  return {
    async listTerminals(worktreeId?: string | null): Promise<TerminalSnapshot> {
      const key = worktreeId ? `wt:${worktreeId}` : 'all'
      const now = Date.now()
      const cached = cache.get(key)
      if (cached && cached.expiresAt > now) return cached.snapshot

      const args = ['terminal', 'list', '--include-visual-layouts', '--json']
      if (worktreeId && worktreeId.includes('::')) {
        args.splice(2, 0, '--worktree', `id:${worktreeId}`)
      }
      const result = await runJson<{
        terminals?: OrcaTerminalRecord[]
        visualLayouts?: OrcaVisualLayout[]
      }>(args)
      const snapshot: TerminalSnapshot = {
        terminals: Array.isArray(result.terminals) ? result.terminals : [],
        visualLayouts: Array.isArray(result.visualLayouts) ? result.visualLayouts : []
      }
      cache.set(key, { expiresAt: now + 800, snapshot })
      return snapshot
    },

    async renameTab(handle: string, title: string): Promise<void> {
      await runJson(['terminal', 'rename', '--terminal', handle, '--title', title, '--json'])
      cache.clear()
    },

    async setPaneTitle(handle: string, title: string): Promise<void> {
      await runJson(['terminal', 'set-pane-title', '--terminal', handle, '--title', title, '--json'])
      cache.clear()
    },

    invalidateCache(): void {
      cache.clear()
    }
  }
}
