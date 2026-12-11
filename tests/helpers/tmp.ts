// Pastas temporárias dos testes. `/tmp` é tmpfs (memória): pasta que sobra ocupa RAM (em 02/12 eram 26.888 pastas e 2,4 GB).
// Toda pasta criada aqui é removida no fim do arquivo de teste (`limpar-tmp.ts`, em `setupFiles`), e `global-tmp.ts` falha a
// rodada se sobrar alguma `plot-motor-*`.
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const criadas: string[] = []

/** Cria `plot-motor-<prefixo>-XXXXXX` no tmpdir e a registra para remoção. */
export async function pastaTemp(prefixo: string): Promise<string> {
  const pasta = await mkdtemp(join(tmpdir(), `plot-motor-${prefixo}-`))
  criadas.push(pasta)
  return pasta
}

export async function removerPastasTemp(): Promise<void> {
  await Promise.all(criadas.splice(0).map((p) => rm(p, { recursive: true, force: true })))
}
