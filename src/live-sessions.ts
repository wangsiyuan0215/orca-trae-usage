// Portions adapted from ZL-Liu713/orca-terminal-session-title (MIT, Copyright (c) 2026 ZL-Liu713).
import { execFile } from 'node:child_process'
import { existsSync, readdirSync, readFileSync, readlinkSync, statSync } from 'node:fs'
import { basename } from 'node:path'

export type LiveSessionBinding = {
  pid: number
  agent: string
  sessionId: string
  terminalHandle: string | null
  paneKey: string | null
  tabId: string | null
  worktreeId: string | null
  source: string
}

export type LiveSessionDiscoverer = {
  discover(): Promise<LiveSessionBinding[]>
}

type PidEnvInfo = {
  terminalHandle: string | null
  paneKey: string | null
  tabId: string | null
  worktreeId: string | null
}

const TRAE_BINS = new Set(['trae', 'trae-cli', 'traecli', 'traex'])

export function extractSessionFromOpenFile(
  agent: string,
  filePath: string
): { sessionId: string; source: string } | null {
  if (!filePath || agent !== 'trae') return null
  const normalized = filePath.replace(/\\/g, '/')
  if (!normalized.includes('/.trae/cli/sessions/')) return null
  const match = /([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.jsonl$/i.exec(normalized)
  if (!match) return null
  return { sessionId: match[1], source: 'lsof:trae-rollout' }
}

function stripWrappingQuotes(value: string): string {
  const trimmed = value.trim()
  if (
    trimmed.length >= 2 &&
    ((trimmed.startsWith("'") && trimmed.endsWith("'")) ||
      (trimmed.startsWith('"') && trimmed.endsWith('"')))
  ) {
    return trimmed.slice(1, -1)
  }
  return trimmed.replace(/^['"]+|['"]+$/g, '')
}

function extractEnvVarFromPsLine(line: string, name: string, allowSpaces = false): string | null {
  const quoted = new RegExp(`(?:^|[\\s.])${name}=(?:'([^']*)'|"([^"]*)")`).exec(line)
  if (quoted) {
    const raw = quoted[1] !== undefined ? quoted[1] : quoted[2]
    const val = (raw as string).trim()
    return val || null
  }
  if (allowSpaces) {
    const spaced = new RegExp(`(?:^|\\s)${name}=(.+?)(?=\\s+[A-Za-z_][A-Za-z0-9_]*=|\\s*$)`).exec(line)
    if (spaced) {
      const val = stripWrappingQuotes(spaced[1])
      return val || null
    }
  }
  const simple = new RegExp(`(?:^|[\\s.])${name}=([^\\s]+)`).exec(line)
  if (!simple) return null
  const val = stripWrappingQuotes(simple[1])
  return val || null
}

export function parseOrcaEnvFromPsOutput(stdout: string): Map<number, PidEnvInfo> {
  const result = new Map<number, PidEnvInfo>()
  for (const rawLine of stdout.split(/\r?\n/)) {
    const line = rawLine.trim()
    if (!line) continue
    const pidMatch = /^(\d+)\s+/.exec(line)
    if (!pidMatch) continue
    const pid = Number.parseInt(pidMatch[1], 10)

    const rawHandle = extractEnvVarFromPsLine(line, 'ORCA_TERMINAL_HANDLE')
    const terminalHandle = rawHandle && rawHandle.startsWith('term_') ? rawHandle : null
    const paneKey =
      extractEnvVarFromPsLine(line, 'ORCA_PANE_KEY') ??
      extractEnvVarFromPsLine(line, 'ORCA_AGENT_PANE')
    const tabId = extractEnvVarFromPsLine(line, 'ORCA_TAB_ID')
    const worktreeId = extractEnvVarFromPsLine(line, 'ORCA_WORKTREE_ID', true)

    if (terminalHandle || paneKey || tabId) {
      result.set(pid, { terminalHandle, paneKey, tabId, worktreeId })
    }
  }
  return result
}

export function parseLsofFilesByPid(stdout: string): Map<number, string[]> {
  const byPid = new Map<number, string[]>()
  let currentPid: number | null = null
  for (const line of stdout.split(/\r?\n/)) {
    if (!line) continue
    const tag = line[0]
    const value = line.slice(1)
    if (tag === 'p') {
      const parsed = Number.parseInt(value, 10)
      currentPid = Number.isFinite(parsed) ? parsed : null
      if (currentPid !== null && !byPid.has(currentPid)) {
        byPid.set(currentPid, [])
      }
    } else if (tag === 'n' && currentPid !== null) {
      byPid.get(currentPid)?.push(value)
    }
  }
  return byPid
}

export type ProcEntry = {
  pid: number
  ppid: number
  tty: string
  comm: string
}

export function parseProcessTable(stdout: string): Map<number, ProcEntry> {
  const table = new Map<number, ProcEntry>()
  for (const rawLine of stdout.split(/\r?\n/)) {
    const trimmed = rawLine.trim()
    if (!trimmed) continue
    const match = /^(\d+)\s+(\d+)\s+(\S+)\s+(.+)$/.exec(trimmed)
    if (!match) continue
    const pid = Number.parseInt(match[1], 10)
    const ppid = Number.parseInt(match[2], 10)
    table.set(pid, {
      pid,
      ppid,
      tty: match[3],
      comm: match[4].trim()
    })
  }
  return table
}

export function isOrcaManagedTerminalProcess(pid: number, table: ReadonlyMap<number, ProcEntry>): boolean {
  const self = table.get(pid)
  if (!self) return false
  // Detached sessions and shared daemons have no controlling terminal and inherit one terminal's env.
  if (/^\?+$/.test(self.tty)) return false

  let cur = self.ppid
  const visited = new Set<number>([pid])
  while (cur > 1 && !visited.has(cur)) {
    visited.add(cur)
    const parent = table.get(cur)
    if (!parent) break
    if (basename(parent.comm).toLowerCase().includes('orca')) return true
    cur = parent.ppid
  }
  return false
}

export function parseLinuxProcEnv(environRaw: string): PidEnvInfo | null {
  const vars = new Map<string, string>()
  for (const item of environRaw.split('\0')) {
    const eq = item.indexOf('=')
    if (eq <= 0) continue
    const key = item.slice(0, eq)
    if (key.startsWith('ORCA_')) {
      vars.set(key, item.slice(eq + 1))
    }
  }

  const rawHandle = vars.get('ORCA_TERMINAL_HANDLE')?.trim() ?? ''
  const terminalHandle = rawHandle.startsWith('term_') ? rawHandle : null
  const paneKey = (vars.get('ORCA_PANE_KEY') ?? vars.get('ORCA_AGENT_PANE'))?.trim() || null
  const tabId = vars.get('ORCA_TAB_ID')?.trim() || null
  const worktreeId = vars.get('ORCA_WORKTREE_ID')?.trim() || null

  if (!terminalHandle && !paneKey && !tabId) return null
  return { terminalHandle, paneKey, tabId, worktreeId }
}

function readLinuxProcEnv(pid: number): PidEnvInfo | null | undefined {
  try {
    return parseLinuxProcEnv(readFileSync(`/proc/${pid}/environ`, 'utf8'))
  } catch {
    return undefined
  }
}

function readLinuxProcOpenFiles(pids: readonly number[]): Map<number, string[]> | null {
  if (!existsSync('/proc')) return null
  const byPid = new Map<number, string[]>()
  for (const pid of pids) {
    const fdDir = `/proc/${pid}/fd`
    let fds: string[]
    try {
      fds = readdirSync(fdDir)
    } catch {
      continue
    }
    const paths: string[] = []
    for (const fd of fds) {
      let target: string
      try {
        target = readlinkSync(`${fdDir}/${fd}`)
      } catch {
        continue
      }
      if (!target.replace(/\\/g, '/').includes('/.trae/cli/sessions/')) continue
      paths.push(target)
    }
    if (paths.length > 0) byPid.set(pid, paths)
  }
  return byPid
}

function runCommand(
  file: string,
  args: string[],
  options: { timeout: number; maxBuffer: number }
): Promise<{ error: Error | null; stdout: string }> {
  return new Promise((resolve) => {
    execFile(file, args, options, (error, stdout) => {
      resolve({ error, stdout: String(stdout) })
    })
  })
}

function safeMtimeMs(filePath: string): number {
  try {
    return statSync(filePath).mtimeMs
  } catch {
    return 0
  }
}

export type LiveSessionDiscovererOptions = {
  platform?: NodeJS.Platform
}

export function createLiveSessionDiscoverer(options: LiveSessionDiscovererOptions = {}): LiveSessionDiscoverer {
  const platform = options.platform ?? process.platform
  const pidEnvCache = new Map<number, PidEnvInfo | null>()

  return {
    async discover(): Promise<LiveSessionBinding[]> {
      if (platform !== 'darwin' && platform !== 'linux') return []

      const psRes = await runCommand('ps', ['-eo', 'pid=,ppid=,tty=,comm='], {
        timeout: 3000,
        maxBuffer: 2 * 1024 * 1024
      })
      if (psRes.error) return []

      const procTable = parseProcessTable(psRes.stdout)
      const agentByPid = new Map<number, string>()
      for (const proc of procTable.values()) {
        const binName = basename(proc.comm).toLowerCase()
        if (!TRAE_BINS.has(binName)) continue
        if (!isOrcaManagedTerminalProcess(proc.pid, procTable)) continue
        agentByPid.set(proc.pid, 'trae')
      }

      for (const cachedPid of pidEnvCache.keys()) {
        if (!agentByPid.has(cachedPid)) pidEnvCache.delete(cachedPid)
      }
      if (agentByPid.size === 0) return []

      const uncachedPids = Array.from(agentByPid.keys()).filter((pid) => !pidEnvCache.has(pid))
      if (uncachedPids.length > 0) {
        const remainingForPs: number[] = []
        if (platform === 'linux') {
          for (const pid of uncachedPids) {
            const fromProc = readLinuxProcEnv(pid)
            if (fromProc !== undefined) pidEnvCache.set(pid, fromProc)
            else remainingForPs.push(pid)
          }
        } else {
          remainingForPs.push(...uncachedPids)
        }
        if (remainingForPs.length > 0) {
          const envRes = await runCommand(
            'ps',
            ['eww', '-p', remainingForPs.join(','), '-o', 'pid=,command='],
            { timeout: 3000, maxBuffer: 8 * 1024 * 1024 }
          )
          if (!envRes.error) {
            const parsed = parseOrcaEnvFromPsOutput(envRes.stdout)
            for (const pid of remainingForPs) {
              pidEnvCache.set(pid, parsed.get(pid) ?? null)
            }
          }
        }
      }

      const orcaPids: number[] = []
      for (const pid of agentByPid.keys()) {
        if (pidEnvCache.get(pid)) orcaPids.push(pid)
      }
      if (orcaPids.length === 0) return []

      let filesByPid: Map<number, string[]> | null = platform === 'linux' ? readLinuxProcOpenFiles(orcaPids) : null
      if (!filesByPid) {
        const lsofRes = await runCommand(
          'lsof',
          ['-n', '-P', '-a', '-p', orcaPids.join(','), '-F', 'pn'],
          { timeout: 4000, maxBuffer: 4 * 1024 * 1024 }
        )
        if (lsofRes.error && !lsofRes.stdout) return []
        filesByPid = parseLsofFilesByPid(lsofRes.stdout)
      }

      const bestByTarget = new Map<string, { binding: LiveSessionBinding; mtime: number }>()
      for (const pid of orcaPids) {
        const env = pidEnvCache.get(pid) as PidEnvInfo
        const agent = agentByPid.get(pid) as string
        const files = filesByPid.get(pid)
        if (!files || files.length === 0) continue

        const sessions = new Map<string, { sessionId: string; mtime: number; source: string }>()
        for (const filePath of files) {
          const hit = extractSessionFromOpenFile(agent, filePath)
          if (!hit) continue
          const mtime = safeMtimeMs(filePath)
          const previous = sessions.get(hit.sessionId)
          if (!previous || mtime > previous.mtime) {
            sessions.set(hit.sessionId, { ...hit, mtime })
          }
        }
        // A process with several open Trae sessions is a shared app-server daemon, not one terminal.
        if (sessions.size !== 1) continue
        const best = sessions.values().next().value as { sessionId: string; mtime: number; source: string }

        const targetKey = env.terminalHandle ?? env.paneKey ?? `pid:${pid}`
        const candidate: LiveSessionBinding = {
          pid,
          agent,
          sessionId: best.sessionId,
          terminalHandle: env.terminalHandle,
          paneKey: env.paneKey,
          tabId: env.tabId,
          worktreeId: env.worktreeId,
          source: best.source
        }
        const prev = bestByTarget.get(targetKey)
        if (!prev || best.mtime > prev.mtime) {
          bestByTarget.set(targetKey, { binding: candidate, mtime: best.mtime })
        }
      }

      return Array.from(bestByTarget.values()).map((entry) => entry.binding)
    }
  }
}
