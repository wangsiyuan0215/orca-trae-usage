import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('..', import.meta.url))
if (!existsSync(join(root, '.orca', 'types', 'tsconfig.json'))) {
  console.error('Missing .orca/types/tsconfig.json. Run `orca plugin types .` first.')
  process.exit(1)
}

// Isolated under git-ignored .orca so the plugin folder stays dependency-free.
const dir = join(root, '.orca', 'typecheck')
mkdirSync(dir, { recursive: true })
writeFileSync(
  join(dir, 'package.json'),
  `${JSON.stringify(
    {
      private: true,
      dependencies: { typescript: '5.9.3', '@types/node': '22.20.8' }
    },
    null,
    2
  )}\n`
)
writeFileSync(
  join(dir, 'tsconfig.json'),
  `${JSON.stringify(
    {
      extends: '../types/tsconfig.json',
      compilerOptions: {
        typeRoots: ['../types', './node_modules/@types'],
        types: ['node', 'orca', 'orca-host', 'orca-frame', 'orca-worker', 'orca-services', 'orca-testing']
      },
      include: ['../../src']
    },
    null,
    2
  )}\n`
)

const npmCli =
  process.platform === 'win32'
    ? join(dirname(process.execPath), 'node_modules', 'npm', 'bin', 'npm-cli.js')
    : join(dirname(process.execPath), '..', 'lib', 'node_modules', 'npm', 'bin', 'npm-cli.js')

function run(args, cwd) {
  const result = spawnSync(process.execPath, args, { stdio: 'inherit', cwd })
  if (result.error) throw result.error
  if (result.status !== 0) process.exit(result.status ?? 1)
}

// Bin symlinks make `orca plugin inspect` reject the plugin folder.
run([npmCli, 'install', '--no-audit', '--no-fund', '--ignore-scripts', '--no-bin-links'], dir)
run([join(dir, 'node_modules', 'typescript', 'bin', 'tsc'), '-p', join(dir, 'tsconfig.json')], root)
