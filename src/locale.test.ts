import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { assert, test } from 'orca/testing'
import { detectLocale } from './locale'

const realNow = Date.now
let skew = 0
Date.now = () => realNow() + skew
const advance = () => {
  skew += 5000
}
process.on('exit', () => {
  Date.now = realNow
})

const platformDescriptor = Object.getOwnPropertyDescriptor(process, 'platform')!
const ENV_KEYS = [
  'ORCA_PROFILE_DB',
  'ORCA_SUPPORT_DIR',
  'LC_ALL',
  'LC_MESSAGES',
  'LANG',
  'HOME',
  'USERPROFILE',
  'APPDATA',
  'XDG_CONFIG_HOME',
  'PATH'
] as const

function withEnv(values: Partial<Record<(typeof ENV_KEYS)[number], string | undefined>>, fn: () => void): void {
  const saved = new Map<string, string | undefined>()
  for (const key of ENV_KEYS) saved.set(key, process.env[key])
  for (const [key, value] of Object.entries(values)) {
    if (value === undefined) delete process.env[key]
    else process.env[key] = value
  }
  try {
    fn()
  } finally {
    for (const [key, value] of saved) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
  }
}

function setPlatform(value: string): void {
  Object.defineProperty(process, 'platform', { ...platformDescriptor, value })
}

function writeProfileDb(path: string, payload: string | null | undefined): void {
  mkdirSync(dirname(path), { recursive: true })
  const db = new DatabaseSync(path)
  db.exec('CREATE TABLE profile_state_documents (domain TEXT, payload TEXT)')
  if (payload !== undefined) {
    db.prepare('INSERT INTO profile_state_documents (domain, payload) VALUES (?, ?)').run('settings', payload)
  }
  db.close()
}

function tempDir(): string {
  return mkdtempSync(join(tmpdir(), 'trae-usage-locale-'))
}

test('uses a usable panel locale and rejects C or POSIX values', () => {
  const dir = tempDir()
  try {
    setPlatform('linux')
    withEnv(
      { LANG: 'en-US', LC_ALL: undefined, LC_MESSAGES: undefined, ORCA_PROFILE_DB: undefined, ORCA_SUPPORT_DIR: dir },
      () => {
        assert.equal(detectLocale('en-US'), 'en-US')
        assert.equal(detectLocale(' zh_CN '), 'zh-CN')
        assert.equal(detectLocale('zh-Hans-CN'), 'zh-Hans-CN')
        advance()
        assert.equal(detectLocale('   '), 'en-US')
        assert.equal(detectLocale('C'), 'en-US')
        assert.equal(detectLocale('C.UTF-8'), 'en-US')
        assert.equal(detectLocale('POSIX'), 'en-US')
        assert.equal(detectLocale(null), 'en-US')
      }
    )
  } finally {
    setPlatform(platformDescriptor.value)
    rmSync(dir, { recursive: true, force: true })
  }
})

test('falls back through the locale environment variables', () => {
  const dir = tempDir()
  try {
    setPlatform('linux')
    withEnv(
      {
        ORCA_PROFILE_DB: undefined,
        ORCA_SUPPORT_DIR: dir,
        LC_ALL: 'C',
        LC_MESSAGES: 'zh_CN',
        LANG: 'fr_FR'
      },
      () => {
        advance()
        assert.equal(detectLocale(null), 'zh-CN')
      }
    )
    withEnv(
      {
        ORCA_PROFILE_DB: undefined,
        ORCA_SUPPORT_DIR: dir,
        LC_ALL: 'POSIX',
        LC_MESSAGES: 'C.UTF-8',
        LANG: 'fr_FR.UTF-8'
      },
      () => {
        advance()
        assert.equal(detectLocale(null), 'fr-FR.UTF-8')
      }
    )
    withEnv(
      {
        ORCA_PROFILE_DB: undefined,
        ORCA_SUPPORT_DIR: dir,
        LC_ALL: undefined,
        LC_MESSAGES: undefined,
        LANG: undefined
      },
      () => {
        advance()
        assert.equal(detectLocale(null), 'en')
      }
    )
  } finally {
    setPlatform(platformDescriptor.value)
    rmSync(dir, { recursive: true, force: true })
  }
})

test('reads AppleLocale on macOS and falls back when it fails or is unusable', () => {
  const dir = tempDir()
  const tools = join(dir, 'tools')
  mkdirSync(tools)
  const script = (name: string, body: string) => {
    const path = join(tools, name)
    writeFileSync(path, `#!/bin/sh\n${body}\n`)
    chmodSync(path, 0o755)
    return path
  }
  try {
    setPlatform('darwin')
    if (platformDescriptor.value !== 'win32') {
      script('defaults', `printf '%s\\n' 'ja_JP'`)
      withEnv(
        { ORCA_PROFILE_DB: undefined, ORCA_SUPPORT_DIR: dir, LC_ALL: undefined, LC_MESSAGES: undefined, LANG: 'de_DE', PATH: tools },
        () => {
          advance()
          assert.equal(detectLocale(null), 'ja-JP')
        }
      )

      script('defaults', `printf '%s\\n' 'C'`)
      withEnv(
        { ORCA_PROFILE_DB: undefined, ORCA_SUPPORT_DIR: dir, LC_ALL: undefined, LC_MESSAGES: undefined, LANG: 'de_DE', PATH: tools },
        () => {
          advance()
          assert.equal(detectLocale(null), 'de-DE')
        }
      )

      script('defaults', 'exit 1')
      withEnv(
        { ORCA_PROFILE_DB: undefined, ORCA_SUPPORT_DIR: dir, LC_ALL: undefined, LC_MESSAGES: undefined, LANG: 'de_DE', PATH: tools },
        () => {
          advance()
          assert.equal(detectLocale(null), 'de-DE')
        }
      )
    } else {
      withEnv(
        { ORCA_PROFILE_DB: undefined, ORCA_SUPPORT_DIR: dir, LC_ALL: undefined, LC_MESSAGES: undefined, LANG: 'de_DE', PATH: join(dir, 'missing') },
        () => {
          advance()
          assert.equal(detectLocale(null), 'de-DE')
        }
      )
    }
  } finally {
    setPlatform(platformDescriptor.value)
    rmSync(dir, { recursive: true, force: true })
  }
})

test('reads Orca uiLanguage from the profile database and caches it', () => {
  const dir = tempDir()
  const first = join(dir, 'first.db')
  const second = join(dir, 'second.db')
  try {
    writeProfileDb(first, JSON.stringify({ uiLanguage: 'zh-CN' }))
    writeProfileDb(second, JSON.stringify({ uiLanguage: 'en-GB' }))
    setPlatform('linux')
    withEnv(
      { ORCA_PROFILE_DB: first, ORCA_SUPPORT_DIR: undefined, LC_ALL: undefined, LC_MESSAGES: undefined, LANG: 'fr_FR' },
      () => {
        advance()
        assert.equal(detectLocale(null), 'zh-CN')
        process.env.ORCA_PROFILE_DB = second
        assert.equal(detectLocale(null), 'zh-CN')
        advance()
        assert.equal(detectLocale(null), 'en-GB')
      }
    )
  } finally {
    setPlatform(platformDescriptor.value)
    rmSync(dir, { recursive: true, force: true })
  }
})

test('ignores missing, empty or malformed uiLanguage values', () => {
  const dir = tempDir()
  const cases: Array<[string, string | null | undefined, string]> = [
    ['no-row.db', undefined, 'en-US'],
    ['null-payload.db', null, 'en-US'],
    ['empty-payload.db', '', 'en-US'],
    ['bad-json.db', '{broken', 'en-US'],
    ['number-lang.db', JSON.stringify({ uiLanguage: 7 }), 'en-US'],
    ['system-lang.db', JSON.stringify({ uiLanguage: 'system' }), 'en-US'],
    ['blank-lang.db', JSON.stringify({ uiLanguage: '' }), 'en-US'],
    ['good-lang.db', JSON.stringify({ uiLanguage: 'zh-TW' }), 'zh-TW']
  ]
  try {
    setPlatform('linux')
    for (const [name, payload, expected] of cases) {
      const path = join(dir, name)
      writeProfileDb(path, payload)
      withEnv(
        { ORCA_PROFILE_DB: path, ORCA_SUPPORT_DIR: undefined, LC_ALL: undefined, LC_MESSAGES: undefined, LANG: 'en-US' },
        () => {
          advance()
          assert.equal(detectLocale(null), expected, name)
        }
      )
    }
    const broken = join(dir, 'not-a-db.db')
    writeFileSync(broken, 'not a sqlite file')
    withEnv(
      { ORCA_PROFILE_DB: broken, ORCA_SUPPORT_DIR: undefined, LC_ALL: undefined, LC_MESSAGES: undefined, LANG: 'en-US' },
      () => {
        advance()
        assert.equal(detectLocale(null), 'en-US')
      }
    )
    withEnv(
      { ORCA_PROFILE_DB: join(dir, 'missing.db'), ORCA_SUPPORT_DIR: undefined, LC_ALL: undefined, LC_MESSAGES: undefined, LANG: 'en-US' },
      () => {
        advance()
        assert.equal(detectLocale(null), 'en-US')
      }
    )
  } finally {
    setPlatform(platformDescriptor.value)
    rmSync(dir, { recursive: true, force: true })
  }
})

test('computes the default profile database path per platform', () => {
  const dir = tempDir()
  const home = join(dir, 'home')
  const appdata = join(dir, 'appdata')
  const xdg = join(dir, 'xdg')
  const cases: Array<{
    name: string
    platform: string
    env: Partial<Record<(typeof ENV_KEYS)[number], string | undefined>>
    path: string
    expected: string
  }> = [
    {
      name: 'darwin',
      platform: 'darwin',
      env: { HOME: home, USERPROFILE: home, APPDATA: undefined, XDG_CONFIG_HOME: undefined },
      path: join(home, 'Library', 'Application Support', 'orca', 'profiles', 'local-default', 'profile-state.db'),
      expected: 'zh-CN'
    },
    {
      name: 'win32 appdata',
      platform: 'win32',
      env: { HOME: home, USERPROFILE: home, APPDATA: appdata, XDG_CONFIG_HOME: undefined },
      path: join(appdata, 'orca', 'profiles', 'local-default', 'profile-state.db'),
      expected: 'en-GB'
    },
    {
      name: 'win32 profile',
      platform: 'win32',
      env: { HOME: home, USERPROFILE: home, APPDATA: undefined, XDG_CONFIG_HOME: undefined },
      path: join(home, 'AppData', 'Roaming', 'orca', 'profiles', 'local-default', 'profile-state.db'),
      expected: 'zh-CN'
    },
    {
      name: 'linux xdg',
      platform: 'linux',
      env: { HOME: home, USERPROFILE: home, APPDATA: undefined, XDG_CONFIG_HOME: xdg },
      path: join(xdg, 'orca', 'profiles', 'local-default', 'profile-state.db'),
      expected: 'en-GB'
    },
    {
      name: 'linux config',
      platform: 'linux',
      env: { HOME: home, USERPROFILE: home, APPDATA: undefined, XDG_CONFIG_HOME: undefined },
      path: join(home, '.config', 'orca', 'profiles', 'local-default', 'profile-state.db'),
      expected: 'zh-CN'
    }
  ]
  try {
    for (const item of cases) {
      writeProfileDb(item.path, JSON.stringify({ uiLanguage: item.expected }))
      setPlatform(item.platform)
      withEnv(
        {
          ...item.env,
          ORCA_PROFILE_DB: undefined,
          ORCA_SUPPORT_DIR: undefined,
          LC_ALL: undefined,
          LC_MESSAGES: undefined,
          LANG: 'en-US'
        },
        () => {
          advance()
          assert.equal(detectLocale(null), item.expected, item.name)
        }
      )
    }
    setPlatform('linux')
    withEnv(
      {
        HOME: join(dir, 'empty-home'),
        USERPROFILE: join(dir, 'empty-home'),
        APPDATA: undefined,
        XDG_CONFIG_HOME: undefined,
        ORCA_PROFILE_DB: undefined,
        ORCA_SUPPORT_DIR: undefined,
        LC_ALL: undefined,
        LC_MESSAGES: undefined,
        LANG: 'en-US'
      },
      () => {
        advance()
        assert.equal(detectLocale(null), 'en-US')
      }
    )
  } finally {
    setPlatform(platformDescriptor.value)
    rmSync(dir, { recursive: true, force: true })
  }
})
