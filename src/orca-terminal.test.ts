import cp from 'node:child_process'
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { syncBuiltinESMExports } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { assert, test } from 'orca/testing'
import {
  createOrcaCliClient,
  findTerminalRecord,
  inspectTabLayout,
  resolveOrcaBinary,
  type OrcaTerminalRecord,
  type OrcaVisualLayout
} from './orca-terminal'

const realPlatform = Object.getOwnPropertyDescriptor(process, 'platform')!

type ExecCallback = (error: Error | null, stdout: string, stderr: string) => void
type ExecCall = { file: string; args: string[]; options: { env?: NodeJS.ProcessEnv } }

async function withExecFile(
  fake: (file: string, args: string[], options: unknown, callback: ExecCallback) => void,
  fn: () => Promise<void>
): Promise<void> {
  const original = cp.execFile
  ;(cp as unknown as { execFile: unknown }).execFile = fake
  syncBuiltinESMExports()
  try {
    await fn()
  } finally {
    ;(cp as unknown as { execFile: unknown }).execFile = original
    syncBuiltinESMExports()
  }
}

function jsonResponse(result: unknown): string {
  return JSON.stringify({ ok: true, result })
}

test('resolves the orca binary for every platform and override', () => {
  const seen: string[] = []
  const never = (candidate: string) => {
    seen.push(candidate)
    return false
  }

  assert.equal(
    resolveOrcaBinary('darwin', { env: {}, homeDir: '/h', isExecutable: never }),
    'orca'
  )
  assert.deepEqual(seen, [
    '/Applications/Orca.app/Contents/Resources/bin/orca',
    join('/h', '.orca', 'cli', 'bin', 'orca'),
    '/usr/local/bin/orca',
    '/opt/homebrew/bin/orca'
  ])

  seen.length = 0
  assert.equal(
    resolveOrcaBinary('linux', { env: {}, homeDir: '/h', isExecutable: never }),
    'orca-ide'
  )
  assert.deepEqual(seen, [
    join('/h', '.orca', 'cli', 'bin', 'orca'),
    '/usr/local/bin/orca-ide',
    '/usr/bin/orca-ide',
    '/usr/local/bin/orca'
  ])

  seen.length = 0
  assert.equal(
    resolveOrcaBinary('win32', {
      env: { LOCALAPPDATA: '/la' },
      homeDir: '/h',
      execPath: '/e/node.exe',
      cwd: '/c',
      isExecutable: never
    }),
    'orca.exe'
  )
  assert.deepEqual(seen, [
    join('/la', 'Programs', 'orca', 'resources', 'bin', 'orca.exe'),
    join(dirname('/e/node.exe'), 'resources', 'bin', 'orca.exe'),
    join('/c', 'resources', 'bin', 'orca.exe')
  ])

  seen.length = 0
  resolveOrcaBinary('win32', {
    env: {},
    homeDir: '/h',
    execPath: '/e/node.exe',
    cwd: '/c',
    isExecutable: never
  })
  assert.equal(seen.includes(join('/la', 'Programs', 'orca', 'resources', 'bin', 'orca.exe')), false)

  seen.length = 0
  assert.equal(
    resolveOrcaBinary('darwin', {
      env: { ORCA_CLI_BIN_DIR: '/bin' },
      homeDir: '/h',
      isExecutable: never
    }),
    'orca'
  )
  assert.deepEqual(seen.slice(0, 2), [join('/bin', 'orca'), join('/bin', 'orca')])

  seen.length = 0
  assert.equal(
    resolveOrcaBinary('win32', {
      env: { ORCA_CLI_BIN_DIR: '/bin' },
      homeDir: '/h',
      execPath: '/e/node.exe',
      cwd: '/c',
      isExecutable: never
    }),
    'orca.exe'
  )
  assert.deepEqual(seen.slice(0, 2), [join('/bin', 'orca.exe'), join('/bin', 'orca.exe')])

  assert.equal(
    resolveOrcaBinary('linux', {
      env: { ORCA_CLI_COMMAND: '/custom/orca' },
      homeDir: '/h',
      isExecutable: (candidate) => candidate === '/custom/orca'
    }),
    '/custom/orca'
  )
  assert.equal(
    resolveOrcaBinary('linux', {
      env: { ORCA_CLI_COMMAND: '/custom/orca' },
      homeDir: '/h',
      isExecutable: (candidate) => candidate === '/usr/bin/orca-ide'
    }),
    '/usr/bin/orca-ide'
  )

  const dir = mkdtempSync(join(tmpdir(), 'trae-usage-orca-bin-'))
  try {
    const bin = join(dir, realPlatform.value === 'win32' ? 'orca.exe' : 'orca')
    writeFileSync(bin, '')
    if (realPlatform.value !== 'win32') chmodSync(bin, 0o755)
    assert.equal(
      resolveOrcaBinary(realPlatform.value, {
        env: { ORCA_CLI_COMMAND: bin },
        homeDir: dir,
        isExecutable: undefined
      }),
      bin
    )
    const fallback = resolveOrcaBinary('darwin', {
      env: { ORCA_CLI_COMMAND: join(dir, 'missing') },
      homeDir: dir,
      isExecutable: undefined
    })
    assert.notEqual(fallback, join(dir, 'missing'))
    assert.equal(typeof resolveOrcaBinary(), 'string')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('inspects visual layouts and finds terminal records', () => {
  assert.equal(inspectTabLayout([], 'tab', 'leaf'), null)
  assert.equal(inspectTabLayout([{ root: undefined }], 'tab', 'leaf'), null)
  assert.equal(inspectTabLayout([{ root: { type: 'group' } }], 'tab', 'leaf'), null)
  assert.equal(inspectTabLayout([{ root: { type: 'terminal' } }], 'tab', 'leaf'), null)
  assert.equal(inspectTabLayout([{ root: { type: 'group', tabs: [] } }], 'tab', 'leaf'), null)

  const layouts: OrcaVisualLayout[] = [
    {
      root: {
        type: 'split',
        first: undefined,
        second: {
          type: 'group',
          tabs: [
            {
              tabId: 'other',
              title: 'Other',
              panes: { type: 'terminal', leafId: 'other-leaf' }
            },
            {
              tabId: 'tab',
              title: 'Main',
              panes: {
                type: 'split',
                first: {
                  type: 'terminal',
                  leafId: 'leaf',
                  paneTitle: 'Pane',
                  title: 'Terminal title'
                },
                second: {
                  type: 'terminal',
                  title: 'Fallback title'
                }
              }
            }
          ]
        }
      }
    }
  ]
  assert.deepEqual(inspectTabLayout(layouts, 'tab', 'leaf'), {
    tabTitle: 'Main',
    paneCount: 2,
    paneTitle: 'Pane'
  })
  assert.deepEqual(inspectTabLayout(layouts, 'tab', 'missing'), {
    tabTitle: 'Main',
    paneCount: 2,
    paneTitle: null
  })
  assert.deepEqual(
    inspectTabLayout(
      [
        {
          root: {
            type: 'group',
            tabs: [
              {
                tabId: 'tab',
                title: null,
                panes: {
                  type: 'split',
                  first: { type: 'terminal', leafId: 'a', paneTitle: null, title: 'Title' },
                  second: { type: 'terminal', leafId: 'b' }
                }
              }
            ]
          }
        }
      ],
      'tab',
      'b'
    ),
    { tabTitle: null, paneCount: 2, paneTitle: null }
  )
  assert.deepEqual(
    inspectTabLayout(
      [
        {
          root: {
            type: 'group',
            tabs: [
              {
                tabId: 'tab',
                title: 'Empty',
                panes: { type: 'split', first: undefined, second: { type: 'group' } }
              }
            ]
          }
        }
      ],
      'tab',
      'leaf'
    ),
    { tabTitle: 'Empty', paneCount: 1, paneTitle: null }
  )
  assert.deepEqual(
    inspectTabLayout(
      [
        {
          root: {
            type: 'split',
            first: {
              type: 'group',
              tabs: [{ tabId: 'tab', title: 'First', panes: { type: 'terminal', leafId: 'leaf' } }]
            },
            second: { type: 'group', tabs: [] }
          }
        }
      ],
      'tab',
      'leaf'
    ),
    { tabTitle: 'First', paneCount: 1, paneTitle: null }
  )
  assert.deepEqual(
    inspectTabLayout(
      [
        {
          root: {
            type: 'group',
            tabs: [
              {
                tabId: 'tab',
                title: 'Nested',
                panes: {
                  type: 'group',
                  tabs: [
                    {
                      tabId: 'nested',
                      panes: { type: 'terminal', leafId: 'leaf', paneTitle: 'Nested pane' }
                    }
                  ]
                }
              }
            ]
          }
        }
      ],
      'tab',
      'leaf'
    ),
    { tabTitle: 'Nested', paneCount: 1, paneTitle: 'Nested pane' }
  )
  assert.deepEqual(
    inspectTabLayout(
      [
        {
          root: {
            type: 'group',
            tabs: [{ tabId: 'tab', title: 'Title', panes: { type: 'terminal', leafId: 'leaf', paneTitle: null, title: 'Fallback' } }]
          }
        }
      ],
      'tab',
      'leaf'
    ),
    { tabTitle: 'Title', paneCount: 1, paneTitle: 'Fallback' }
  )

  const terminals: OrcaTerminalRecord[] = [
    {
      handle: 'term_1',
      ptyId: 'pty_1',
      tabId: 'tab_1',
      leafId: 'leaf_1',
      title: 'One'
    }
  ]
  assert.equal(findTerminalRecord(terminals, { paneKey: 'tab_1:leaf_1' })?.handle, 'term_1')
  assert.equal(findTerminalRecord(terminals, { paneKey: 'tab_x:leaf_x', terminalId: 'term_1' })?.handle, 'term_1')
  assert.equal(findTerminalRecord(terminals, { terminalId: 'pty_1' })?.handle, 'term_1')
  assert.equal(findTerminalRecord(terminals, { terminalId: 'leaf_1' })?.handle, 'term_1')
  assert.equal(findTerminalRecord(terminals, { terminalId: 'missing' }), null)
  assert.equal(findTerminalRecord(terminals, {}), null)
})

test('lists terminals with caching, worktree scoping and cache invalidation', async () => {
  const calls: ExecCall[] = []
  let response = jsonResponse({
    terminals: [{ handle: 'term_1', tabId: 'tab_1', leafId: 'leaf_1', title: 'One' }],
    visualLayouts: [{ worktreeId: 'wt' }]
  })
  const realNow = Date.now
  let now = 1000
  Date.now = () => now
  try {
    await withExecFile(
      (file, args, options, callback) => {
        calls.push({ file, args, options: options as { env?: NodeJS.ProcessEnv } })
        callback(null, response, '')
      },
      async () => {
        const client = createOrcaCliClient('/fake/orca')
        const first = await client.listTerminals('wt::1')
        assert.equal(first.terminals[0]?.handle, 'term_1')
        assert.deepEqual(first.visualLayouts, [{ worktreeId: 'wt' }])
        assert.deepEqual(calls[0]?.args, [
          'terminal',
          'list',
          '--worktree',
          'id:wt::1',
          '--include-visual-layouts',
          '--json'
        ])

        await client.listTerminals('wt::1')
        assert.equal(calls.length, 1)

        await client.listTerminals('plain')
        assert.deepEqual(calls[1]?.args, ['terminal', 'list', '--include-visual-layouts', '--json'])

        await client.listTerminals(null)
        assert.deepEqual(calls[2]?.args, ['terminal', 'list', '--include-visual-layouts', '--json'])

        now += 801
        await client.listTerminals('wt::1')
        assert.equal(calls.length, 4)

        response = jsonResponse({})
        const empty = await client.listTerminals('empty')
        assert.deepEqual(empty, { terminals: [], visualLayouts: [] })

        client.invalidateCache()
        const before = calls.length
        await client.listTerminals('empty')
        assert.equal(calls.length, before + 1)

        await client.renameTab('term_1', 'New title')
        assert.deepEqual(calls.at(-1)?.args, [
          'terminal',
          'rename',
          '--terminal',
          'term_1',
          '--title',
          'New title',
          '--json'
        ])
        const afterRename = calls.length
        await client.listTerminals('empty')
        assert.equal(calls.length, afterRename + 1)

        await client.setPaneTitle('term_1', 'Pane title')
        assert.deepEqual(calls.at(-1)?.args, [
          'terminal',
          'set-pane-title',
          '--terminal',
          'term_1',
          '--title',
          'Pane title',
          '--json'
        ])

        const defaultClient = createOrcaCliClient()
        await defaultClient.listTerminals('default')
        assert.ok(calls.at(-1)?.file)
      }
    )
  } finally {
    Date.now = realNow
  }
})

test('surfaces orca CLI errors and strips ELECTRON_RUN_AS_NODE from the child environment', async () => {
  const saved = process.env.ELECTRON_RUN_AS_NODE
  process.env.ELECTRON_RUN_AS_NODE = '1'
  const responses: Array<string | Error> = [
    JSON.stringify({ ok: false, error: { message: 'boom' } }),
    JSON.stringify({ ok: false }),
    'not json',
    new Error('spawn failed')
  ]
  let optionsSeen: { env?: NodeJS.ProcessEnv } | undefined
  try {
    await withExecFile(
      (_file, _args, options, callback) => {
        optionsSeen = options as { env?: NodeJS.ProcessEnv }
        const next = responses.shift()!
        if (next instanceof Error) callback(next, '', '')
        else callback(null, next, '')
      },
      async () => {
        const client = createOrcaCliClient('/fake/orca')
        await assert.rejects(() => client.listTerminals('one'), /boom/)
        await assert.rejects(() => client.listTerminals('two'), /returned ok=false/)
        await assert.rejects(() => client.listTerminals('three'), (error: unknown) => error instanceof SyntaxError)
        await assert.rejects(() => client.listTerminals('four'), /spawn failed/)
      }
    )
    assert.equal(optionsSeen?.env && 'ELECTRON_RUN_AS_NODE' in optionsSeen.env, false)
  } finally {
    if (saved === undefined) delete process.env.ELECTRON_RUN_AS_NODE
    else process.env.ELECTRON_RUN_AS_NODE = saved
  }
})
