// Fechamento, item 3: o índice se recupera quando só `plot_memoria` some, e "capítulo aceito" tem um critério único
// (manuscrito em `outputPath`) para ecos, continuidade e finais de capítulo. E o final do mesmo narrador no dossiê.
import { createClient } from '@libsql/client'
import { readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { clienteDoBanco } from '../src/banco'
import { buscar, sincronizar } from '../src/memoria/indice'
import { montarDossie } from '../src/livro/livro'
import { criarLivro, LIVRO } from './helpers/livro'
import { pastaTemp } from './helpers/tmp'

afterEach(() => {
  delete process.env.PLOT_LIVROS_DIR
  delete process.env.PLOT_DADOS_DIR
})

describe('índice: recuperação', () => {
  it('apagar só plot_memoria (o hash continua em plot_memoria_capitulos) reindexa o capítulo', async () => {
    const banco = createClient({ url: ':memory:' })
    const texto = 'O guindaste do cais rangeu.\n\nA carga balançou no ar.'
    const capitulo = { capitulo: 'P01', ordem: 1, texto }
    expect(await sincronizar(banco, 'L', [capitulo])).toEqual(['P01'])
    expect(await sincronizar(banco, 'L', [capitulo])).toEqual([]) // em dia: não reindexa
    await banco.execute('DELETE FROM plot_memoria')
    expect((await banco.execute('SELECT count(*) AS n FROM plot_memoria_capitulos')).rows[0]!.n).toBe(1)
    expect(await sincronizar(banco, 'L', [capitulo])).toEqual(['P01'])
    expect(await buscar(banco, { livro: 'L', capitulos: ['P01'], consulta: '"guindaste"', limite: 5 })).toHaveLength(1)
  })

  it('capítulo sem parágrafo de prosa não é reindexado a cada chamada', async () => {
    const banco = createClient({ url: ':memory:' })
    const vazio = { capitulo: 'P09', ordem: 9, texto: '# Só um título\n' }
    expect(await sincronizar(banco, 'L', [vazio])).toEqual(['P09'])
    expect(await sincronizar(banco, 'L', [vazio])).toEqual([])
  })
})

describe('critério único de capítulo aceito: manuscrito em outputPath', () => {
  const continuidadeP01 = { versao: 1, capitulos: [{ chapterId: 'P01', order: 1, continuity: { summary: 'resumo-do-P01', facts: [{ id: 'F-P01', statement: 'fato-do-P01', status: 'active', quote: 'a porta se fechou' }], openThreads: [] } }] }

  async function preparar() {
    const raiz = await pastaTemp('aceito')
    const livro = await criarLivro(join(raiz, 'livros'))
    process.env.PLOT_LIVROS_DIR = join(raiz, 'livros')
    process.env.PLOT_DADOS_DIR = join(raiz, 'dados')
    await writeFile(join(livro.pasta, 'continuidade.json'), JSON.stringify(continuidadeP01))
    // O plano de P02 precisa citar um personagem do cânone e ter ao menos dois termos raros em comum com o P01 aceito, senão não há eco.
    const mapa = join(livro.pasta, 'planejamento/MAPA.md')
    await writeFile(mapa, (await readFile(mapa, 'utf-8')).replace('PLANO-DE-P02: Remi parte.', 'PLANO-DE-P02: Remi parte, e revê o guindaste e a lanterna.'))
    return livro
  }

  it('com manuscrito e entrada, os ecos, a continuidade e o final do capítulo anterior entram', async () => {
    await preparar()
    const { texto } = await montarDossie(LIVRO, 'P02')
    expect(texto).toContain('fato-do-P01')
    expect(texto).toContain('# Final do capítulo anterior (P01)')
    expect(texto).toContain('# Ecos de capítulos anteriores')
  })

  it('entrada em continuidade.json sem manuscrito não é capítulo aceito: nada dele entra no dossiê', async () => {
    const livro = await preparar()
    await rm(join(livro.pasta, 'manuscrito/P01.md'))
    const { texto, aceitos } = await montarDossie(LIVRO, 'P02')
    expect(aceitos).toEqual([])
    expect(texto).not.toContain('fato-do-P01')
    expect(texto).not.toContain('# CONTINUIDADE')
    expect(texto).not.toContain('# Final do capítulo anterior')
    expect(texto).not.toContain('# Ecos de capítulos anteriores')
  })

  it('manuscrito sem entrada em continuidade.json é aceito: ecos e final do anterior entram, continuidade não', async () => {
    const livro = await preparar()
    await rm(join(livro.pasta, 'continuidade.json'))
    const { texto } = await montarDossie(LIVRO, 'P02')
    expect(texto).toContain('# Final do capítulo anterior (P01)')
    expect(texto).toContain('# Ecos de capítulos anteriores')
    expect(texto).not.toContain('# CONTINUIDADE')
  })
})

describe('final do último capítulo aceito do mesmo narrador', () => {
  const SECAO = '# Final do último capítulo aceito do mesmo narrador'

  // P01 (Remi) e P02 (Lior) aceitos; P03 volta ao Remi.
  async function preparar() {
    const raiz = await pastaTemp('pov')
    const livro = await criarLivro(join(raiz, 'livros'))
    process.env.PLOT_LIVROS_DIR = join(raiz, 'livros')
    process.env.PLOT_DADOS_DIR = join(raiz, 'dados')
    const caminho = join(livro.pasta, 'livro.json')
    const definicao = JSON.parse(await readFile(caminho, 'utf-8'))
    const [p01, p02] = definicao.chapters
    definicao.chapters = [p01, { ...p02, pov: 'Lior' }, { ...p02, id: 'P03', order: 3, title: 'Titulo P03', pov: 'Remi', sceneIds: [], outputPath: 'manuscrito/P03.md' }]
    await writeFile(caminho, JSON.stringify(definicao))
    await writeFile(join(livro.pasta, 'manuscrito/P02.md'), 'Lior contou as caixas.\n\nFINAL-DE-P02: o turno acabou.\n')
    return livro
  }

  it('o anterior é de outro narrador: entram o final dele e o do último capítulo aceito do mesmo narrador', async () => {
    await preparar()
    const { texto } = await montarDossie(LIVRO, 'P03')
    expect(texto).toContain('# Final do capítulo anterior (P02), já aceito\n\nLior contou as caixas.')
    const secao = texto.slice(texto.indexOf(`${SECAO} (P01, Remi)`))
    expect(secao).toContain('FINAL-DE-P01: a porta se fechou.')
    expect(secao).not.toContain('FINAL-DE-P02')
  })

  it('sem capítulo aceito do mesmo narrador antes deste, a seção não entra', async () => {
    const livro = await preparar()
    await rm(join(livro.pasta, 'manuscrito/P01.md'))
    const { texto } = await montarDossie(LIVRO, 'P03')
    expect(texto).toContain('# Final do capítulo anterior (P02)')
    expect(texto).not.toContain(SECAO)
  })

  it('o anterior é do mesmo narrador: só o final do anterior, sem repetir', async () => {
    const raiz = await pastaTemp('pov')
    await criarLivro(join(raiz, 'livros'))
    process.env.PLOT_LIVROS_DIR = join(raiz, 'livros')
    process.env.PLOT_DADOS_DIR = join(raiz, 'dados')
    const { texto } = await montarDossie(LIVRO, 'P02')
    expect(texto).toContain('# Final do capítulo anterior (P01)')
    expect(texto).not.toContain(SECAO)
  })
})

describe('banco do motor', () => {
  it('o cliente do banco é um só por arquivo e grava em PLOT_DADOS_DIR', async () => {
    const raiz = await pastaTemp('banco')
    process.env.PLOT_DADOS_DIR = join(raiz, 'dados')
    expect(clienteDoBanco()).toBe(clienteDoBanco())
    // `createClient({ timeout: 5000 })`: o SQLite espera 5 s por um banco travado.
    expect(Number((await clienteDoBanco().execute('PRAGMA busy_timeout')).rows[0]!.timeout)).toBe(5000)
    await clienteDoBanco().execute('CREATE TABLE IF NOT EXISTS t (a)')
    expect((await createClient({ url: `file:${join(raiz, 'dados', 'plot-motor.db')}` }).execute("SELECT name FROM sqlite_master WHERE name = 't'")).rows).toHaveLength(1)
  })
})
