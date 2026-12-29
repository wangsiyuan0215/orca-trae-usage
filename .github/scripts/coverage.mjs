// Fails unless every code position of the gated files ran in at least one test run.
// Usage: node .github/scripts/coverage.mjs <NODE_V8_COVERAGE dir>...  (dirs from any OS are merged)
import { readFileSync, readdirSync } from 'node:fs'
import { SourceMap } from 'node:module'
import { join } from 'node:path'

const GATED = ['api.ts', 'auth.ts', 'usage.ts', 'i18n.ts', 'locale.ts', 'trae-titles.ts', 'orca-terminal.ts', 'live-sessions.ts', 'worker.ts', 'panel.tsx']
const positions = new Map(GATED.map((name) => [name, new Map()]))
const strip = (url) => url.split('?')[0]

for (const dir of process.argv.slice(2)) {
  for (const entry of readdirSync(dir, { recursive: true })) {
    if (!String(entry).endsWith('.json')) continue
    let coverage
    try {
      coverage = JSON.parse(readFileSync(join(dir, String(entry)), 'utf8'))
    } catch {
      // A short-lived child killed mid-write can leave an empty or truncated file.
      continue
    }
    const { result = [], 'source-map-cache': maps = {} } = coverage
    for (const script of result) {
      const seen = positions.get(strip(script.url).match(/\/src\/([\w-]+\.tsx?)$/)?.[1])
      const cached = seen && Object.entries(maps).find(([url]) => strip(url) === strip(script.url))?.[1]
      if (!cached) continue
      const { data, lineLengths } = cached
      const starts = [0]
      for (const length of lineLengths) starts.push(starts.at(-1) + length + 1)
      // Inner ranges come after the ranges that contain them, so they overwrite their counts.
      const counts = new Int32Array(starts.at(-1)).fill(-1)
      const ranges = script.functions.flatMap((fn) => fn.ranges).sort((a, b) => a.startOffset - b.startOffset || b.endOffset - a.endOffset)
      for (const range of ranges) counts.fill(range.count, range.startOffset, Math.min(range.endOffset, counts.length))
      const map = new SourceMap(data)
      lineLengths.forEach((length, line) => {
        for (let column = 0; column < length; column++) {
          const hit = map.findEntry(line, column)
          if (hit?.generatedLine !== line || hit.generatedColumn !== column || hit.originalLine == null) continue
          const key = `${hit.originalLine}:${hit.originalColumn}`
          seen.set(key, seen.get(key) || counts[starts[line] + column] > 0)
        }
      })
    }
  }
}

let failed = false
for (const [name, seen] of positions) {
  const missed = [...seen].filter(([, hit]) => !hit).map(([key]) => key.split(':').map(Number))
  const covered = seen.size - missed.length
  console.log(`${name}: ${seen.size ? ((100 * covered) / seen.size).toFixed(2) : '0.00'}% (${covered}/${seen.size} code positions)`)
  if (!seen.size || missed.length) failed = true
  const source = readFileSync(join('src', name), 'utf8').split('\n')
  for (const [line, column] of missed.sort((a, b) => a[0] - b[0] || a[1] - b[1])) {
    console.log(`  not run: src/${name}:${line + 1}:${column + 1}  ${source[line].slice(column, column + 70).trim()}`)
  }
}
if (failed) {
  console.error('Coverage must be 100% for ' + GATED.join(', ') + '.')
  process.exit(1)
}
