// `setupFiles` do vitest: roda antes dos imports do arquivo de teste. Define
// `PLOT_DADOS_DIR`/`PLOT_LIVROS_DIR` para pastas temporárias, removendo o
// fallback para o motor real mesmo quando um teste apaga a variável.
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll } from 'vitest'
import { removerPastasTemp } from './tmp'

const dados = await mkdtemp(join(tmpdir(), 'plot-motor-dados-'))
const livros = await mkdtemp(join(tmpdir(), 'plot-motor-livros-'))
process.env.PLOT_DADOS_DIR = dados
process.env.PLOT_LIVROS_DIR = livros

afterAll(async () => {
  await Promise.all([rm(dados, { recursive: true, force: true }), rm(livros, { recursive: true, force: true })])
  await removerPastasTemp()
})
