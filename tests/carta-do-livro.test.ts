// Carta ao escritor (09/12/2026): a seção `## Carta ao escritor` do parecer do último ato fechado entra no dossiê do
// escritor como `# Carta do livro até aqui`, e só nele.
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { cartaDoLivroAteAqui, montarDossie } from '../src/livro/livro'
import { cartaAoEscritorDoParecer, conferirParecerDeAto, TITULO_CARTA_NO_DOSSIE } from '../src/livro/parecer-de-ato'
import { dossieParaAuditorFactual, dossieParaAuditorVoz, dossieParaEscritor, dossieParaReauditoria, dossieParaRevisor, pedidoAuditor } from '../src/livro/pedidos'
import { criarLivro, LIVRO } from './helpers/livro'
import { pastaTemp } from './helpers/tmp'

afterEach(() => {
  delete process.env.PLOT_LIVROS_DIR
  delete process.env.PLOT_DADOS_DIR
})

const CARTA = 'CARTA-DO-ATO-1: o leitor já viu três chegadas de barco no mesmo molde, nos capítulos P01 e P02.'
const parecerComCarta = (carta: string) =>
  ['## Veredito', 'Se sustenta.', '', '## Micro', '', 'Nenhum achado.', '', '## O que funciona e deve ser preservado', 'O cais.', '', '## Carta ao escritor', '', carta, ''].join('\n')

async function preparar(opcoes: { atos?: unknown[]; terceiroCapitulo?: boolean } = {}) {
  const raiz = await pastaTemp('carta')
  process.env.PLOT_LIVROS_DIR = join(raiz, 'livros')
  process.env.PLOT_DADOS_DIR = join(raiz, 'dados')
  const livro = await criarLivro(process.env.PLOT_LIVROS_DIR, { atos: opcoes.atos ?? [{ id: 'ato1', ultimoCapitulo: 'P01' }] })
  if (opcoes.terceiroCapitulo) {
    const json = JSON.parse(await readFile(join(livro.pasta, 'livro.json'), 'utf-8'))
    json.chapters.push({ ...json.chapters[1], id: 'P03', order: 3, title: 'Titulo P03', outputPath: 'manuscrito/P03.md' })
    await writeFile(join(livro.pasta, 'livro.json'), JSON.stringify(json))
  }
  return livro
}
const gravarParecer = async (pasta: string, ato: string, texto: string) => {
  await mkdir(join(pasta, 'pareceres', 'atos'), { recursive: true })
  await writeFile(join(pasta, 'pareceres', 'atos', `${ato}.md`), texto)
}

describe('cartaAoEscritorDoParecer', () => {
  it('pega o texto da seção até o próximo título, ou o fim', () => {
    expect(cartaAoEscritorDoParecer(parecerComCarta(CARTA))).toBe(CARTA)
    expect(cartaAoEscritorDoParecer(`## Carta ao escritor\nA.\n\n## Outra\nB.`)).toBe('A.')
  })
  it('sem a seção, ou com a seção vazia, devolve undefined', () => {
    expect(cartaAoEscritorDoParecer('## Veredito\nok')).toBeUndefined()
    expect(cartaAoEscritorDoParecer('## Carta ao escritor\n\n')).toBeUndefined()
  })
  it('a conferência de citações do parecer não quebra com a carta (sem linhas Trecho)', () => {
    expect(conferirParecerDeAto(parecerComCarta(CARTA), ['Parágrafo qualquer.']).erros).toEqual([])
  })
})

describe('carta no dossiê do escritor', () => {
  it('o parecer do ato fechado antes do capítulo vira a seção do dossiê do capítulo seguinte', async () => {
    const { pasta } = await preparar()
    await gravarParecer(pasta, 'ato1', parecerComCarta(CARTA))
    const { texto } = await montarDossie(LIVRO, 'P02')
    expect(texto).toContain(`${TITULO_CARTA_NO_DOSSIE}\n\n${CARTA}`)
    expect(await cartaDoLivroAteAqui(LIVRO, 2)).toBe(CARTA)
    // As três formas do escritor leem `dossieParaEscritor` (prepararPastaAgente e o núcleo da chamada única).
    expect(dossieParaEscritor(texto)).toContain(`${TITULO_CARTA_NO_DOSSIE}\n\n${CARTA}`)
  })

  it('o capítulo do próprio ato (o que o fecha) não recebe a carta', async () => {
    const { pasta } = await preparar()
    await gravarParecer(pasta, 'ato1', parecerComCarta(CARTA))
    expect((await montarDossie(LIVRO, 'P01')).texto).not.toContain(TITULO_CARTA_NO_DOSSIE)
  })

  it('parecer sem a seção, sem parecer ou só com o parecer do ato "livro": o dossiê fica como está', async () => {
    const { pasta } = await preparar()
    const sem = (await montarDossie(LIVRO, 'P02')).texto
    await gravarParecer(pasta, 'ato1', '## Veredito\nok\n\n## Micro\n\nNenhum achado.\n')
    expect((await montarDossie(LIVRO, 'P02')).texto).toBe(sem)
    await gravarParecer(pasta, 'livro', parecerComCarta('CARTA-DO-LIVRO-INTEIRO'))
    expect((await montarDossie(LIVRO, 'P02')).texto).toBe(sem)
    expect(sem).not.toContain(TITULO_CARTA_NO_DOSSIE)
  })

  it('vale a carta do ato fechado mais recente antes do capítulo', async () => {
    const { pasta } = await preparar({ atos: [{ id: 'ato1', ultimoCapitulo: 'P01' }, { id: 'ato2', ultimoCapitulo: 'P02' }], terceiroCapitulo: true })
    await gravarParecer(pasta, 'ato1', parecerComCarta('CARTA-ATO-UM'))
    await gravarParecer(pasta, 'ato2', parecerComCarta('CARTA-ATO-DOIS'))
    expect(await cartaDoLivroAteAqui(LIVRO, 2)).toBe('CARTA-ATO-UM')
    expect(await cartaDoLivroAteAqui(LIVRO, 3)).toBe('CARTA-ATO-DOIS')
  })

  it('auditores e revisor não recebem a carta', async () => {
    const { pasta } = await preparar()
    await gravarParecer(pasta, 'ato1', parecerComCarta(CARTA))
    const { texto } = await montarDossie(LIVRO, 'P02')
    expect(texto).toContain(CARTA)
    expect(dossieParaRevisor(texto)).not.toContain(CARTA)
    expect(dossieParaAuditorFactual(texto)).not.toContain(CARTA)
    expect(dossieParaAuditorVoz(texto)).not.toContain(CARTA)
    expect(dossieParaReauditoria(texto)).not.toContain(CARTA)
    const primeira = pedidoAuditor(texto, 'Candidato.', undefined)
    expect(primeira).not.toContain(CARTA)
    expect(primeira).not.toContain(TITULO_CARTA_NO_DOSSIE)
    expect(primeira).toContain('CANON-DO-TESTE')
    expect(pedidoAuditor(texto, 'Candidato.', [])).not.toContain(CARTA)
  })
})
