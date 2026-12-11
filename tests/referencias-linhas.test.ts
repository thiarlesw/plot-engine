import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { conferirPlano } from '../src/livro/conferencia'
import { montarDossie } from '../src/livro/livro'
import { criarLivro, LIVRO } from './helpers/livro'
import { pastaTemp } from './helpers/tmp'

const originalLivrosDir = process.env.PLOT_LIVROS_DIR
const originalDadosDir = process.env.PLOT_DADOS_DIR

afterEach(() => {
  if (originalLivrosDir === undefined) delete process.env.PLOT_LIVROS_DIR
  else process.env.PLOT_LIVROS_DIR = originalLivrosDir
  if (originalDadosDir === undefined) delete process.env.PLOT_DADOS_DIR
  else process.env.PLOT_DADOS_DIR = originalDadosDir
})

type RefJson = { path: string; section?: string; lines?: { start: number; end: number } }
type CapJson = { id: string; plan: RefJson[]; beatsPath?: string }

async function livroComPlanoPorLinhas(linhas: { start: number; end: number } | undefined, extra?: (cap: CapJson) => void) {
  const raiz = await pastaTemp('referencias-linhas')
  process.env.PLOT_LIVROS_DIR = join(raiz, 'livros')
  process.env.PLOT_DADOS_DIR = join(raiz, 'dados')
  const { pasta } = await criarLivro(process.env.PLOT_LIVROS_DIR, { semMarcadores: true })
  const livroJson = JSON.parse(await readFile(join(pasta, 'livro.json'), 'utf-8')) as { chapters: CapJson[] }
  const p02 = livroJson.chapters.find((c) => c.id === 'P02')!
  const refMapa = p02.plan.find((r) => r.path === 'planejamento/MAPA.md')!
  delete refMapa.section
  if (linhas) refMapa.lines = linhas
  extra?.(p02)
  await writeFile(join(pasta, 'livro.json'), JSON.stringify(livroJson))
  return pasta
}

describe('referência por intervalo de linhas (lines) no livro.json', () => {
  it('montarDossie recorta o intervalo declarado e o título diz linhas, não a seção inteira', async () => {
    await livroComPlanoPorLinhas({ start: 9, end: 11 })
    const dossie = await montarDossie(LIVRO, 'P02')
    expect(dossie.texto).toContain('# Plano: planejamento/MAPA.md (linhas 9–11)')
    expect(dossie.texto).toContain('PLANO-DE-P02')
    expect(dossie.texto).not.toContain('DETALHE-DE-P02')
    expect(dossie.texto).not.toContain('FORA-DA-SECAO')
  })

  it('conferirPlano avisa que a referência por linhas muda quando o arquivo muda', async () => {
    await livroComPlanoPorLinhas({ start: 9, end: 11 })
    const { bloqueios, avisos } = await conferirPlano(LIVRO, 'P02')
    expect(bloqueios).toEqual([])
    expect(avisos.some((a) => a.includes('linhas 9–11') && a.includes('muda de lugar quando o arquivo muda'))).toBe(true)
  })

  it('intervalo que começa depois do fim do arquivo vira bloqueio', async () => {
    await livroComPlanoPorLinhas({ start: 999, end: 1000 })
    const { bloqueios } = await conferirPlano(LIVRO, 'P02')
    expect(bloqueios.some((b) => b.includes('não cabe em planejamento/MAPA.md'))).toBe(true)
  })

  it('section e lines juntos são recusados pelo schema', async () => {
    await livroComPlanoPorLinhas(undefined, (cap) => {
      const refMapa = cap.plan.find((r) => r.path === 'planejamento/MAPA.md')!
      refMapa.section = '### Capítulo 02 (P02)'
      refMapa.lines = { start: 9, end: 11 }
    })
    const { bloqueios } = await conferirPlano(LIVRO, 'P02')
    expect(bloqueios.some((b) => b.includes('não é válido'))).toBe(true)
  })

  it('conferirPlano avisa quando beatsPath declarado não existe', async () => {
    await livroComPlanoPorLinhas({ start: 9, end: 11 }, (cap) => {
      cap.beatsPath = 'notas/batidas-que-faltam.md'
    })
    const { avisos } = await conferirPlano(LIVRO, 'P02')
    expect(avisos.some((a) => a.includes('As batidas declaradas deste capítulo não existem (notas/batidas-que-faltam.md)'))).toBe(true)
  })
})
