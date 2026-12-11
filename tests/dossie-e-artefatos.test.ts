// VOZ global e artefatos de outra run: achado 8 da auditoria contra o Bun (06/12/2026).
import { readFile, writeFile, mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { arquivarArtefatosSoltos, montarDossie } from '../src/livro/livro'
import { criarLivro, LIVRO } from './helpers/livro'
import { pastaTemp } from './helpers/tmp'

afterEach(() => {
  delete process.env.PLOT_LIVROS_DIR
  delete process.env.PLOT_DADOS_DIR
})

async function preparar() {
  const raiz = await pastaTemp('dossie-artefatos')
  process.env.PLOT_LIVROS_DIR = join(raiz, 'livros')
  process.env.PLOT_DADOS_DIR = join(raiz, 'dados')
  return criarLivro(process.env.PLOT_LIVROS_DIR)
}

describe('VOZ global do livro (Bun: manifest.sources.voice, estado.js:2425)', () => {
  it('`voice` do livro.json abre a VOZ de todo capítulo, sem repetir o que o capítulo já lista', async () => {
    const { pasta } = await preparar()
    await writeFile(join(pasta, 'VOZ-GLOBAL.md'), 'VOZ-GLOBAL-DO-LIVRO\n')
    const json = JSON.parse(await readFile(join(pasta, 'livro.json'), 'utf-8'))
    json.voice = [{ path: 'VOZ-GLOBAL.md' }, { path: 'VOZ.md' }]
    await writeFile(join(pasta, 'livro.json'), JSON.stringify(json))
    const { texto } = await montarDossie(LIVRO, 'P02')
    const voz = texto.slice(texto.indexOf('# VOZ'), texto.indexOf('# CANON'))
    expect(voz).toContain('VOZ-GLOBAL-DO-LIVRO')
    expect(voz.indexOf('VOZ-GLOBAL-DO-LIVRO')).toBeLessThan(voz.indexOf('VOZ-DO-TESTE'))
    expect(voz.split('VOZ-DO-TESTE')).toHaveLength(2)
  })
})

describe('artefatos de outra run (Bun: pasta de trabalho por tentativa, estado.js:987)', () => {
  it('rascunho e parecer soltos de outra run saem do caminho; o que está no git fica', async () => {
    const { pasta, git } = await preparar()
    await mkdir(join(pasta, 'rascunhos/P02'), { recursive: true })
    await mkdir(join(pasta, 'pareceres/P02'), { recursive: true })
    await writeFile(join(pasta, 'rascunhos/P02/rodada-00.md'), 'ACEITO-ANTES\n')
    git('add', '-A')
    git('commit', '-q', '-m', 'rodada aceita')
    await writeFile(join(pasta, 'rascunhos/P02/rodada-04.md'), 'RUN-ANTERIOR\n')
    await writeFile(join(pasta, 'pareceres/P02/rodada-04.json'), '{"run":"anterior"}\n')
    const movidos = await arquivarArtefatosSoltos(LIVRO, 'P02', 'abcdef12-3456')
    expect(movidos.sort()).toEqual(['pareceres/P02/anteriores/antes-de-abcdef12/rodada-04.json', 'rascunhos/P02/anteriores/antes-de-abcdef12/rodada-04.md'])
    expect(await readFile(join(pasta, 'rascunhos/P02/anteriores/antes-de-abcdef12/rodada-04.md'), 'utf-8')).toBe('RUN-ANTERIOR\n')
    await expect(readFile(join(pasta, 'rascunhos/P02/rodada-04.md'), 'utf-8')).rejects.toMatchObject({ code: 'ENOENT' })
    expect(await readFile(join(pasta, 'rascunhos/P02/rodada-00.md'), 'utf-8')).toBe('ACEITO-ANTES\n')
    // Repetir não move de novo o que já foi guardado.
    expect(await arquivarArtefatosSoltos(LIVRO, 'P02', 'outra-run')).toEqual([])
  })
})
