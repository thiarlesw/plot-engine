// Build do motor com TypeScript (`tsc -p tsconfig.build.json`, sem bundler).
import { execFileSync } from 'node:child_process'
import { rmSync, statSync } from 'node:fs'
import { join } from 'node:path'

const saida = 'dist/main.js'
rmSync('dist', { recursive: true, force: true })
execFileSync(join(process.cwd(), 'node_modules/.bin/tsc'), ['-p', 'tsconfig.build.json'], {
  stdio: 'inherit',
})
const bytes = statSync(saida).size
console.log(JSON.stringify({ entrada: 'src/main.ts', saida, bytes, erros: 0, avisos: 0 }))
