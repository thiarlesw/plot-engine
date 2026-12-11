// `globalSetup` do vitest. A rodada inteira usa um TMPDIR próprio (os workers herdam o ambiente; `os.tmpdir()` o lê a cada
// chamada), então tudo que os testes e o código sob teste criam em /tmp cai numa pasta só. No fim, se sobrou alguma
// `plot-motor-*` nela, a rodada falha (lista as pastas); a pasta da rodada é removida de qualquer jeito, para não ocupar RAM.
import { mkdtemp, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

export default async function setup() {
  const original = process.env.TMPDIR
  const rodada = await mkdtemp(join(tmpdir(), 'plotmotor-rodada-'))
  process.env.TMPDIR = rodada
  return async () => {
    if (original === undefined) delete process.env.TMPDIR
    else process.env.TMPDIR = original
    const sobras = (await readdir(rodada)).filter((nome) => nome.startsWith('plot-motor-'))
    await rm(rodada, { recursive: true, force: true })
    if (sobras.length) throw new Error(`${sobras.length} pasta(s) temporária(s) plot-motor-* sobraram nos testes (removidas agora): ${sobras.slice(0, 10).join(', ')}${sobras.length > 10 ? ', ...' : ''}`)
  }
}
