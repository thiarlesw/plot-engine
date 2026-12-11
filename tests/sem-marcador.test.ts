// Fechamento, item 1: o autor não usa marcador de cena em lugar nenhum (nem ID no planejamento, nem separador na
// prosa). Um livro sem nenhum marcador precisa passar por conferência, dossiê, ecos e validação de parecer.
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { conferirPlano } from '../src/livro/conferencia'
import { lerLivro, montarDossie } from '../src/livro/livro'
import { parecerSchema } from '../src/livro/parecer'
import { blocosDoPlano, ECOS_POR_CENA } from '../src/memoria/ecos'
import { criarLivro, LIVRO } from './helpers/livro'
import { pastaTemp } from './helpers/tmp'

afterEach(() => {
  delete process.env.PLOT_LIVROS_DIR
  delete process.env.PLOT_DADOS_DIR
})

// Plano de P02 em dois parágrafos, sem ID de cena. O segundo é o que combina com o P01 aceito.
const PLANO_P02 = 'PLANO-DE-P02: Remi parte.\n\nRemi lembra o guindaste e a lanterna do cais.'

async function livroSemMarcador() {
  const raiz = await pastaTemp('semmarca')
  const livro = await criarLivro(join(raiz, 'livros'), { semMarcadores: true })
  process.env.PLOT_LIVROS_DIR = join(raiz, 'livros')
  process.env.PLOT_DADOS_DIR = join(raiz, 'dados')
  const mapa = join(livro.pasta, 'planejamento/MAPA.md')
  await writeFile(mapa, (await readFile(mapa, 'utf-8')).replace('PLANO-DE-P02: Remi parte.', PLANO_P02))
  return { raiz, livro }
}

describe('livro sem nenhum marcador de cena', () => {
  it('o livro.json sem sceneIds é válido', async () => {
    await livroSemMarcador()
    const { capitulos } = await lerLivro(LIVRO)
    expect(capitulos.every((c) => c.sceneIds.length === 0)).toBe(true)
  })

  it('a conferência não exige ID de cena: sem bloqueio e sem aviso sobre cenas', async () => {
    await livroSemMarcador()
    const { bloqueios, avisos } = await conferirPlano(LIVRO, 'P02')
    expect(bloqueios).toEqual([])
    expect(avisos.filter((a) => /cena|sceneId/i.test(a))).toEqual([])
  })

  it('blocosDoPlano devolve os parágrafos de prosa do plano, sem títulos', () => {
    expect(blocosDoPlano('### Capítulo 02\n\nPrimeiro bloco.\n\n---\n\nSegundo bloco.\n- item')).toEqual([
      { titulo: 'Plano, trecho 1', texto: 'Primeiro bloco.' },
      { titulo: 'Plano, trecho 2', texto: 'Segundo bloco.\n- item' },
    ])
  })

  it('o dossiê traz ecos do plano do capítulo inteiro, com capítulo e parágrafo, e não inventa cena', async () => {
    await livroSemMarcador()
    const dossie = await montarDossie(LIVRO, 'P02')
    expect(dossie.texto).not.toMatch(/Cenas previstas/)
    expect(dossie.texto).toContain('o plano deste capítulo não declara cenas')
    const secao = dossie.texto.slice(dossie.texto.indexOf('# Ecos de capítulos anteriores'))
    expect(secao).toContain('## Plano, trecho 2')
    expect(secao).not.toContain('## Cena')
    expect(secao).toMatch(/- Capítulo P01, parágrafo 2: Parágrafo 2 do primeiro capítulo: Remi conferiu o guindaste e a lanterna do cais\./)
    for (const parte of secao.split('## ').slice(1)) expect(parte.match(/^- Capítulo P01, parágrafo \d+:/gm)?.length ?? 0).toBeLessThanOrEqual(ECOS_POR_CENA)
  })

  it('com sceneIds declarados e nenhum bloco com o ID, os ecos caem para o plano inteiro', async () => {
    const { livro } = await livroSemMarcador()
    const json = JSON.parse(await readFile(join(livro.pasta, 'livro.json'), 'utf-8'))
    json.chapters[1].sceneIds = ['S2A']
    await writeFile(join(livro.pasta, 'livro.json'), JSON.stringify(json))
    const mapa = join(livro.pasta, 'planejamento/MAPA.md')
    await writeFile(mapa, (await readFile(mapa, 'utf-8')).replace('Remi parte.\n', 'Remi parte. S2A.\n'))
    const dossie = await montarDossie(LIVRO, 'P02')
    expect(dossie.texto).toContain('## Plano, trecho 2')
  })

  it('o parecer sem sceneCoverage é válido', () => {
    const { sceneCoverage: _ignorado, ...semCobertura } = { chapterId: 'P02', verdict: 'pass', findings: [], resolutions: [], sceneCoverage: [], continuity: { summary: 'r', facts: [], openThreads: [] } }
    expect(parecerSchema.safeParse(semCobertura).success).toBe(true)
  })
})
