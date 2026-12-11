import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { montarDossie } from '../src/livro/livro'
import { criarLivro, LIVRO } from './helpers/livro'
import { pastaTemp } from './helpers/tmp'

afterEach(() => {
  delete process.env.PLOT_LIVROS_DIR
  delete process.env.PLOT_DADOS_DIR
})

async function livro(planning?: unknown[]) {
  const raiz = await pastaTemp('planejamento')
  const { pasta } = await criarLivro(join(raiz, 'livros'), { semMarcadores: true })
  process.env.PLOT_LIVROS_DIR = join(raiz, 'livros')
  process.env.PLOT_DADOS_DIR = join(raiz, 'dados')
  await writeFile(join(pasta, 'planejamento/ARCO.md'), '# Arco\n\nARCO-DO-LIVRO.\n')
  if (planning) {
    const arquivo = join(pasta, 'livro.json')
    await writeFile(arquivo, JSON.stringify({ ...JSON.parse(await readFile(arquivo, 'utf-8')), planning }))
  }
}

describe('planejamento global e próximo capítulo no dossiê', () => {
  it('o planejamento do livro entra depois do CANON, sem repetir o que o plano do capítulo já traz', async () => {
    await livro([{ path: 'planejamento/ARCO.md' }, { path: 'planejamento/CONCEPCAO.md' }])
    const { texto } = await montarDossie(LIVRO, 'P01')
    expect(texto).toContain('# Planejamento do livro: planejamento/ARCO.md\n\n# Arco\n\nARCO-DO-LIVRO.')
    expect(texto.indexOf('# CANON')).toBeLessThan(texto.indexOf('# Planejamento do livro'))
    expect(texto).not.toContain('# Planejamento do livro: planejamento/CONCEPCAO.md')
  })

  it('sem planning no livro.json nada muda; o próximo capítulo traz metadados e as seções do plano dele', async () => {
    await livro()
    const p01 = (await montarDossie(LIVRO, 'P01')).texto
    expect(p01).not.toContain('# Planejamento do livro')
    expect(p01).toContain('# Próximo capítulo planejado')
    expect(p01).toContain('"chapterId": "P02"')
    expect(p01).toContain('## Plano: planejamento/MAPA.md (### Capítulo 02 (P02))')
    expect(p01.slice(p01.indexOf('# Próximo capítulo planejado'))).not.toContain('CONCEPCAO-DO-TESTE')
    expect((await montarDossie(LIVRO, 'P02')).texto).not.toContain('# Próximo capítulo planejado')
  })
})
