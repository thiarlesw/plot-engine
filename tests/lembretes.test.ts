// com o teste dos apelidos e o do dossiê, que são deste motor.
import { execFileSync } from 'node:child_process'
import { readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { lerLivro, montarDossie } from '../src/livro/livro'
import { LIMIARES_PADRAO, lembretesDoCapitulo, type LembretesInput } from '../src/livro/lembretes'
import { criarLivro, LIVRO } from './helpers/livro'
import { pastaTemp } from './helpers/tmp'

const origem = (n: number) => ({ chapterId: `c${n}`, chapterOrder: n, quote: 'q' })
const anteriores = Array.from({ length: 6 }, (_, index) => ({
  chapterId: `c${index + 1}`,
  order: index + 1,
  text: index === 0 ? 'Remi chega. Mainha canta na copa.' : 'Remi trabalha.',
}))
const ledger = {
  openThreads: [
    { id: 'T-0001-001', status: 'open', description: 'O brasão na porta', origin: origem(1), lastUpdate: origem(1) },
    { id: 'T-0002-001', status: 'open', description: 'A carta', origin: origem(2), lastUpdate: origem(2) },
  ],
}
const pessoas = [
  { id: 'T', nome: 'Remi' },
  { id: 'Mainha', nome: 'Mainha' },
  { id: 'L', nome: 'Lorenzo' },
]
const input = (options: LembretesInput['options'] = {}): LembretesInput => ({
  continuity: ledger,
  chapter: { chapterId: 'c7', order: 7 },
  anteriores,
  pessoas,
  options,
})

describe('lembretesDoCapitulo (função pura)', () => {
  it('limiares padrão', () => {
    expect(LIMIARES_PADRAO).toEqual({ fioParado: 4, ausente: 5 })
  })

  it('fio parado e personagem ausente passam do limiar; Lorenzo, que nunca apareceu, não é ausência', () => {
    const lembretes = lembretesDoCapitulo(input())
    expect(lembretes.map((item) => item.chave)).toEqual(['fio_parado:T-0001-001', 'fio_parado:T-0002-001', 'personagem_ausente:Mainha'])
    expect(lembretes[0]!.texto).toBe('Fio T-0001-001 sem avanço desde c1 (6 capítulos): O brasão na porta.')
    expect(lembretes[2]!.texto).toBe('Mainha não aparece desde c1 (5 capítulos aceitos sem citar o nome).')
    expect(lembretesDoCapitulo({ ...input(), chapter: { chapterId: 'c6', order: 6 } }).map((item) => item.chave)).toEqual(['fio_parado:T-0001-001'])
    expect(lembretesDoCapitulo(input({ limiares: { fioParado: 10, ausente: 10 } }))).toEqual([])
  })

  it('lembrete marcado como intencional não volta', () => {
    expect(lembretesDoCapitulo(input({ intentionalKeys: ['fio_parado:T-0001-001'] })).map((item) => item.chave)).toEqual(['fio_parado:T-0002-001', 'personagem_ausente:Mainha'])
  })

  it('livro sem fichas não gera lembrete de ausência', () => {
    expect(lembretesDoCapitulo({ continuity: ledger, chapter: { chapterId: 'c7', order: 7 }, anteriores, pessoas: [] }).map((item) => item.chave)).toEqual(['fio_parado:T-0001-001', 'fio_parado:T-0002-001'])
  })

  it('o fio conta pelo último avanço, não pela origem', () => {
    const avancado = { openThreads: [{ id: 'F1', status: 'advanced', description: 'A carta', origin: origem(1), lastUpdate: origem(6) }] }
    expect(lembretesDoCapitulo({ ...input(), continuity: avancado, pessoas: [] })).toEqual([])
  })

  it('citação só no YAML, dentro de outra palavra ou em capítulo futuro não encerra a ausência', () => {
    const capitulos = anteriores.map((chapter) => (chapter.order === 6 ? { ...chapter, text: '---\nnota: Mainha\n---\nA Mainhazinha ficou fora.' } : chapter))
    capitulos.push({ chapterId: 'c8', order: 8, text: 'Mainha voltou.' })
    expect(lembretesDoCapitulo({ ...input(), anteriores: capitulos }).map((l) => l.chave)).toContain('personagem_ausente:Mainha')
  })

  it('apelido conta como citação do personagem', () => {
    const comApelido = [{ id: 'Mainha', nome: 'Mainha', apelidos: ['Dona Zefa'] }]
    const capitulos = anteriores.map((c) => (c.order === 5 ? { ...c, text: 'Dona Zefa fechou a janela.' } : c))
    // Sem o apelido, a última citação é c1 (5 ausentes); com ele, é c5 (1 ausente).
    expect(lembretesDoCapitulo({ ...input(), anteriores: capitulos, pessoas: [{ id: 'Mainha', nome: 'Mainha' }] }).map((l) => l.chave)).toContain('personagem_ausente:Mainha')
    expect(lembretesDoCapitulo({ ...input(), anteriores: capitulos, pessoas: comApelido }).map((l) => l.chave)).not.toContain('personagem_ausente:Mainha')
  })
})

describe('lembretes no dossiê', () => {
  const raizes: string[] = []
  afterEach(async () => {
    delete process.env.PLOT_LIVROS_DIR
    await Promise.all(raizes.splice(0).map((r) => rm(r, { recursive: true, force: true })))
  })

  // P01 (ordem 1) aceito com o fio F1 aberto e o Remi citado; P03..P07 (ordens 2 a 6) aceitos sem citar o Remi; P02 é a ordem 8.
  async function preparar(extra: Record<string, unknown>) {
    const raiz = await pastaTemp('lembretes')
    raizes.push(raiz)
    process.env.PLOT_LIVROS_DIR = join(raiz, 'livros')
    const { pasta } = await criarLivro(join(raiz, 'livros'))
    const definicao = JSON.parse(await readFile(join(pasta, 'livro.json'), 'utf-8'))
    const [p01, p02] = definicao.chapters
    const extras = [3, 4, 5, 6, 7].map((n, i) => ({ ...p02, id: `P0${n}`, order: i + 2, outputPath: `manuscrito/P0${n}.md`, sceneIds: [] }))
    for (const e of extras) await writeFile(join(pasta, e.outputPath), 'Ninguém falou do piloto.\n')
    await writeFile(join(pasta, 'livro.json'), JSON.stringify({ ...definicao, chapters: [p01, ...extras, { ...p02, order: 8 }], ...extra }))
    const vazio = { summary: 'resumo', facts: [], openThreads: [], commitments: [] }
    await writeFile(join(pasta, 'continuidade.json'), JSON.stringify({ versao: 1, capitulos: [{ chapterId: 'P01', order: 1, continuity: { ...vazio, openThreads: [{ id: 'F1', status: 'open', description: 'A carta do cais', evidence: 'Remi conferiu o guindaste' }] } }] }))
    execFileSync('git', ['add', '-A'], { cwd: pasta })
    return pasta
  }

  it('lembra do fio parado e do personagem ausente, depois da continuidade e antes dos ecos', async () => {
    await preparar({ pessoas: [{ id: 'Remi', nome: 'Remi' }] })
    const { texto } = await montarDossie(LIVRO, 'P02')
    const cabecalho = '# Lembretes (operacionais, não são base de achado)'
    expect(texto).toContain(cabecalho)
    expect(texto).toContain('Fio F1 sem avanço desde P01 (7 capítulos): A carta do cais.')
    expect(texto).toContain('Remi não aparece desde P01 (5 capítulos aceitos sem citar o nome).')
    expect(texto.indexOf('# CONTINUIDADE aceita')).toBeLessThan(texto.indexOf(cabecalho))
    const ecos = texto.indexOf('# Ecos de capítulos anteriores')
    if (ecos >= 0) expect(texto.indexOf(cabecalho)).toBeLessThan(ecos)
  })

  it('sem `pessoas` só há o fio; `lembretesIntencionais` e os limiares do livro valem', async () => {
    await preparar({})
    const sem = (await montarDossie(LIVRO, 'P02')).texto
    expect(sem).toContain('Fio F1 sem avanço')
    expect(sem).not.toContain('não aparece desde')

    await preparar({ pessoas: [{ id: 'Remi', nome: 'Remi' }], lembretesIntencionais: [{ chave: 'fio_parado:F1', motivo: 'o autor pausou o fio' }], lembretes: { ausente: 3 } })
    const com = (await montarDossie(LIVRO, 'P02')).texto
    expect(com).not.toContain('Fio F1 sem avanço')
    expect(com).toContain('Remi não aparece desde P01')
  })

  it('livro sem os campos novos não tem seção de lembretes quando nada passou do limiar', async () => {
    const pasta = await preparar({})
    const cont = JSON.parse(await readFile(join(pasta, 'continuidade.json'), 'utf-8'))
    cont.capitulos[0].order = 7
    await writeFile(join(pasta, 'continuidade.json'), JSON.stringify(cont))
    expect((await montarDossie(LIVRO, 'P02')).texto).not.toContain('# Lembretes')
  })

  it('valida os campos novos do livro.json', async () => {
    await preparar({ pessoas: [{ id: '', nome: 'X' }] })
    await expect(lerLivro(LIVRO)).rejects.toThrow()
  })
})
