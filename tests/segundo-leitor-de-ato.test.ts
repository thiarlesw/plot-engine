// Segundo leitor do ato (agy), sem servidor Inngest: o handler da revisão de ato roda com um `step` falso que executa cada
// step na hora, e o claude e o agy são as CLIs falsas. Decisão do autor de 10/12/2026 (beta real).
import { existsSync } from 'node:fs'
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { criarFuncaoRevisaoDeAto } from '../src/inngest/revisao-de-ato'
import { reservarRun } from '../src/inngest/runs'
import { cartaDoLivroAteAqui, montarDossie } from '../src/livro/livro'
import { dossieParaAuditorFactual, dossieParaEscritor, dossieParaReauditoria, dossieParaRevisor, dossieSemCartaDoLivro } from '../src/livro/pedidos'
import { TITULO_CARTA_NO_DOSSIE } from '../src/livro/parecer-de-ato'
import { marcas } from '../src/models/indisponibilidade'
import { secaoDimensoes } from './helpers/dimensoes'
import { instalarClisFalsas, type Roteiro } from './helpers/fake'
import { criarLivro, LIVRO } from './helpers/livro'
import { pastaTemp } from './helpers/tmp'

const pathOriginal = process.env.PATH
afterEach(() => {
  delete process.env.PLOT_LIVROS_DIR
  delete process.env.PLOT_DADOS_DIR
  process.env.PATH = pathOriginal
})

const P3 = 'Parágrafo 3 do primeiro capítulo, com algumas palavras'
const TRECHO_P02 = 'Parágrafo do segundo capítulo'
const CARTA_CLAUDE = 'CARTA-DO-CLAUDE: o leitor já viu três chegadas no mesmo molde.'
const CARTA_SEGUNDO = 'CARTA-DO-SEGUNDO-LEITOR: a contradição do casaco aparece em dois capítulos.'

const comCarta = (carta?: string) => (carta ? ['', '## Carta ao escritor', '', carta, ''] : [''])
const parecerLimpo = (carta?: string, trecho = 'Remi conferiu o guindaste') =>
  ['## Veredito', 'Limpo.', '', '## Macro', 'ok', '', secaoDimensoes(trecho), '## Micro', '', 'Nenhum achado.', ...comCarta(carta)].join('\n')
const parecerComErro = (carta?: string, trecho = P3) =>
  [
    '## Veredito', 'Um erro de fato em P01.', '', '## Macro', 'ok', '', secaoDimensoes('Remi conferiu o guindaste'), '## Micro', '', '### P01',
    '- **Capítulo:** P01', `- **Trecho:** "${trecho}"`, '- **Problema:** contradiz o cânone', '- **Gravidade:** erro', '- **Sugestão:** corrija', ...comCarta(carta),
  ].join('\n')

const ID_SL = 'ATO-ato1-v1-sl-01'
const auditorDaCorrecao = (findingId: string) => ({
  chapterId: 'P01', verdict: 'pass', findings: [], resolutions: [{ findingId, status: 'resolved' }],
  sceneCoverage: [{ id: 'S1A', covered: true }, { id: 'S1B', covered: true }],
  continuity: { summary: 'r', facts: [], openThreads: [] },
  changedSpanChecks: [{ spanId: 'T001', status: 'finding', findingId }],
})
const edicaoDoRevisor = (findingId: string) => ({
  json: { edicoes: [{ findingId, antes: P3, depois: 'Parágrafo 3 do primeiro capítulo, com poucas palavras' }], blockers: [] },
})

async function preparar(opcoes: { atos?: unknown[] } = {}) {
  const raiz = await pastaTemp('segundo-leitor')
  process.env.PLOT_LIVROS_DIR = join(raiz, 'livros')
  process.env.PLOT_DADOS_DIR = join(raiz, 'dados')
  const livro = await criarLivro(process.env.PLOT_LIVROS_DIR, { atos: opcoes.atos ?? [{ id: 'ato1', ultimoCapitulo: 'P01' }] })
  return { raiz, ...livro }
}

async function rodarAto(raiz: string, roteiro: Roteiro, ato = 'ato1') {
  const fakes = await instalarClisFalsas(join(raiz, `fakes-${ato}-${Math.random().toString(36).slice(2, 7)}`), roteiro)
  process.env.PATH = `${fakes.bin}:${pathOriginal}`
  const ids: string[] = []
  const step = {
    run: async <T>(id: string, fn: () => Promise<T> | T) => (ids.push(id), fn()),
    sleepUntil: async () => undefined,
    sendEvent: async () => ({ ids: [] }),
  }
  let fn: ((ctx: unknown) => Promise<unknown>) | undefined
  criarFuncaoRevisaoDeAto({ createFunction: (_c: unknown, f: (ctx: unknown) => Promise<unknown>) => ((fn = f), {}) })
  const run = await reservarRun({ tipo: 'revisao-de-ato', livro: LIVRO })
  const retorno = (await fn!({ event: { data: { sessaoId: run.sessaoId, livro: LIVRO, ato, aplicar: true } }, step, runId: `run-${run.sessaoId}` })) as Record<string, any>
  return { retorno, ids, chamadas: await fakes.chamadas() }
}

describe('segundo leitor do ato: feito e aplicado', () => {
  it('o agy lê o mesmo pedido depois do Claude, aplica o erro, grava o parecer dele e comita', async () => {
    const { raiz, pasta, git } = await preparar()
    const { retorno, chamadas } = await rodarAto(raiz, {
      'claude:revisor de ato': [{ texto: parecerLimpo(CARTA_CLAUDE) }],
      'agy:revisor de ato': [{ texto: parecerComErro(CARTA_SEGUNDO) }],
      'claude:revisor': [edicaoDoRevisor(ID_SL)],
      'claude:auditor': [{ json: auditorDaCorrecao(ID_SL) }],
    })
    expect(retorno).toMatchObject({
      resultado: 'concluido',
      aprovadoLimpo: true,
      errosAplicados: 0,
      segundoLeitor: { estado: 'feito', arquivo: 'pareceres/atos/ato1-segundo-leitor.md', errosEncontrados: 1, errosAplicados: 1, riscosAplicados: 0 },
    })
    expect(retorno.capitulosCorrigidos.map((c: { capitulo: string }) => c.capitulo)).toEqual(['P01'])
    expect(await readFile(join(pasta, 'manuscrito', 'P01.md'), 'utf-8')).toContain('Parágrafo 3 do primeiro capítulo, com poucas palavras')
    expect(existsSync(join(pasta, 'pareceres', 'atos', 'ato1-segundo-leitor.md'))).toBe(true)
    expect(JSON.parse(await readFile(join(pasta, 'pareceres', 'atos', 'ato1-revisado.json'), 'utf-8'))).toMatchObject({ ato: 'ato1', capitulosCorrigidos: ['P01'] })
    expect(git('log', '--format=%s', '--', 'pareceres/atos/ato1-segundo-leitor.md').trim()).toBe('Parecer do segundo leitor de ato: ato ato1, capítulos P01 a P01')
    // O agy recebeu o mesmo pedido do revisor de ato e o claude o dele, nesta ordem; o texto lido é o já corrigido pelo Claude.
    const claude = chamadas.find((c) => c.cli === 'claude' && c.papel === 'revisor de ato')!
    const agy = chamadas.filter((c) => c.cli === 'agy')
    expect(agy).toHaveLength(1)
    expect(agy[0]!.papel).toBe('revisor de ato')
    expect(agy[0]!.cwd).toBe(pasta)
    expect(agy[0]!.usuario).toContain(claude.usuario)
    expect(await marcas()).toEqual([])
  })

  it('a carta do segundo leitor segue a do Claude no dossiê do escritor, e só nele', async () => {
    const { raiz, pasta } = await preparar()
    await rodarAto(raiz, {
      'claude:revisor de ato': [{ texto: parecerLimpo(CARTA_CLAUDE) }],
      'agy:revisor de ato': [{ texto: parecerLimpo(CARTA_SEGUNDO) }],
    })
    expect(await readFile(join(pasta, 'pareceres', 'atos', 'ato1-segundo-leitor.md'), 'utf-8')).toContain(CARTA_SEGUNDO)
    const juntas = `${CARTA_CLAUDE}\n\n${CARTA_SEGUNDO}`
    expect(await cartaDoLivroAteAqui(LIVRO, 2)).toBe(juntas)
    const { texto } = await montarDossie(LIVRO, 'P02')
    expect(texto).toContain(`${TITULO_CARTA_NO_DOSSIE}\n\n${juntas}`)
    expect(dossieParaEscritor(texto)).toContain(`${TITULO_CARTA_NO_DOSSIE}\n\n${juntas}`)
    for (const doDossie of [dossieSemCartaDoLivro(texto), dossieParaRevisor(texto), dossieParaAuditorFactual(texto), dossieParaReauditoria(texto)]) {
      expect(doDossie).not.toContain(CARTA_SEGUNDO)
      expect(doDossie).not.toContain(CARTA_CLAUDE)
    }
  })

  it('o erro que o aplicador não resolve não para o ato: vai a riscosEGostos como risco e o ato conclui', async () => {
    const { raiz, pasta } = await preparar()
    const { retorno } = await rodarAto(raiz, {
      'claude:revisor de ato': [{ texto: parecerLimpo() }],
      'agy:revisor de ato': [{ texto: parecerComErro() }],
      'claude:revisor': [{ json: { edicoes: [], blockers: [`${ID_SL}: exige reescrever a cena`] } }],
    })
    expect(retorno).toMatchObject({ resultado: 'concluido', aprovadoLimpo: true, pendencias: [], segundoLeitor: { estado: 'feito', errosEncontrados: 1, errosAplicados: 0 } })
    expect(retorno.estado).toBeUndefined()
    expect(retorno.riscosEGostos).toHaveLength(1)
    expect(retorno.riscosEGostos[0]).toMatchObject({ capitulo: 'P01', gravidade: 'risco' })
    expect(retorno.riscosEGostos[0].problema).toContain('[erro apontado pelo segundo leitor e não aplicado]')
    expect(existsSync(join(pasta, 'pareceres', 'atos', 'ato1-revisado.json'))).toBe(true)
  })

  it('no livro inteiro só o erro se aplica: o risco do segundo leitor vai a riscosEGostos sem chamar o revisor', async () => {
    const { raiz, pasta } = await preparar()
    await writeFile(join(pasta, 'manuscrito', 'P02.md'), 'Parágrafo do segundo capítulo, com palavras para contar no teste.\n')
    const risco = ['## Veredito', 'Um risco.', '', '## Macro', 'ok', '', secaoDimensoes('Remi conferiu o guindaste'), '## Micro', '', '### P01', '- **Capítulo:** P01', `- **Trecho:** "${P3}"`, '- **Problema:** imagem repetida', '- **Gravidade:** risco', '- **Sugestão:** varie', ''].join('\n')
    const { retorno, chamadas } = await rodarAto(raiz, { 'claude:revisor de ato': [{ texto: parecerLimpo() }], 'agy:revisor de ato': [{ texto: risco }] }, 'livro')
    expect(retorno).toMatchObject({ resultado: 'concluido', aprovadoLimpo: true, segundoLeitor: { estado: 'feito', errosEncontrados: 0, errosAplicados: 0 } })
    expect(retorno.riscosEGostos.map((a: { gravidade: string }) => a.gravidade)).toEqual(['risco'])
    expect(chamadas.filter((c) => c.papel === 'revisor')).toHaveLength(0)
    expect(existsSync(join(pasta, 'pareceres', 'atos', 'livro-segundo-leitor.md'))).toBe(true)
  })

  it('dimensão underdeveloped do segundo leitor não trava o ato', async () => {
    const { raiz } = await preparar()
    const subdesenvolvido = ['## Veredito', 'Fraco.', '', '## Macro', 'ok', '', secaoDimensoes('Remi conferiu o guindaste', 'underdeveloped'), '## Micro', '', 'Nenhum achado.', ''].join('\n')
    const { retorno } = await rodarAto(raiz, { 'claude:revisor de ato': [{ texto: parecerLimpo() }], 'agy:revisor de ato': [{ texto: subdesenvolvido }] })
    expect(retorno).toMatchObject({ resultado: 'concluido', aprovadoLimpo: true, segundoLeitor: { estado: 'feito' } })
  })
})

describe('segundo leitor do ato: sem cota ou com falha segue só com o Claude', () => {
  it.each([
    ['conta recusada (401)', { tipo: 'conta' as const }],
    ['cota esgotada (429)', { tipo: 'cota' as const }],
    ['processo que falha', { tipo: 'erro' as const }],
  ])('%s: o ato conclui com aviso e o agy não deixa marca de indisponibilidade', async (_nome, comportamento) => {
    const { raiz, pasta } = await preparar()
    const { retorno, chamadas } = await rodarAto(raiz, {
      'claude:revisor de ato': [{ texto: parecerLimpo(CARTA_CLAUDE) }],
      'agy:revisor de ato': [comportamento],
    })
    expect(retorno).toMatchObject({ resultado: 'concluido', aprovadoLimpo: true, segundoLeitor: { estado: 'indisponivel' } })
    expect(retorno.segundoLeitor.motivo).toBeTruthy()
    expect(retorno.avisos.join('\n')).toContain('Segundo leitor (agy) indisponível')
    expect(chamadas.filter((c) => c.cli === 'agy')).toHaveLength(1)
    expect(existsSync(join(pasta, 'pareceres', 'atos', 'ato1-segundo-leitor.md'))).toBe(false)
    expect(existsSync(join(pasta, 'pareceres', 'atos', 'ato1-revisado.json'))).toBe(true)
    // Só a carta do Claude chega ao escritor.
    expect(await cartaDoLivroAteAqui(LIVRO, 2)).toBe(CARTA_CLAUDE)
    expect(await marcas()).toEqual([])
  })

  it('o ato seguinte tenta o agy de novo, mesmo depois de uma conta recusada', async () => {
    const { raiz, pasta } = await preparar({ atos: [{ id: 'ato1', ultimoCapitulo: 'P01' }, { id: 'ato2', ultimoCapitulo: 'P02' }] })
    await writeFile(join(pasta, 'manuscrito', 'P02.md'), 'Parágrafo do segundo capítulo, com palavras para contar no teste.\n')
    const primeiro = await rodarAto(raiz, { 'claude:revisor de ato': [{ texto: parecerLimpo() }], 'agy:revisor de ato': [{ tipo: 'conta' }] }, 'ato1')
    expect(primeiro.retorno.segundoLeitor.estado).toBe('indisponivel')
    expect(await marcas()).toEqual([])
    const segundo = await rodarAto(raiz, { 'claude:revisor de ato': [{ texto: parecerLimpo(undefined, TRECHO_P02) }], 'agy:revisor de ato': [{ texto: parecerLimpo(CARTA_SEGUNDO, TRECHO_P02) }] }, 'ato2')
    expect(segundo.retorno).toMatchObject({ resultado: 'concluido', segundoLeitor: { estado: 'feito' } })
    expect(segundo.chamadas.filter((c) => c.cli === 'agy')).toHaveLength(1)
  })

  it('resposta inválida duas vezes: o ato conclui com aviso, depois de um reenvio', async () => {
    const { raiz } = await preparar()
    const falso = parecerComErro(undefined, 'frase que não existe em capítulo nenhum')
    const { retorno, chamadas } = await rodarAto(raiz, {
      'claude:revisor de ato': [{ texto: parecerLimpo() }],
      'agy:revisor de ato': [{ texto: falso }, { texto: falso }],
    })
    expect(retorno).toMatchObject({ resultado: 'concluido', aprovadoLimpo: true, segundoLeitor: { estado: 'indisponivel' } })
    expect(retorno.segundoLeitor.motivo).toContain('duas vezes')
    expect(chamadas.filter((c) => c.cli === 'agy')).toHaveLength(2)
    expect(chamadas.filter((c) => c.cli === 'agy')[1]!.usuario).toContain('# Erro na resposta anterior')
  })

  it('resposta inválida na primeira e boa no reenvio: o parecer do reenvio vale', async () => {
    const { raiz, pasta } = await preparar()
    const { retorno, chamadas } = await rodarAto(raiz, {
      'claude:revisor de ato': [{ texto: parecerLimpo() }],
      'agy:revisor de ato': [{ texto: parecerComErro(undefined, 'frase que não existe em capítulo nenhum') }, { texto: parecerLimpo(CARTA_SEGUNDO) }],
    })
    expect(retorno).toMatchObject({ resultado: 'concluido', segundoLeitor: { estado: 'feito' } })
    expect(chamadas.filter((c) => c.cli === 'agy')).toHaveLength(2)
    expect(await readFile(join(pasta, 'pareceres', 'atos', 'ato1-segundo-leitor.md'), 'utf-8')).toContain(CARTA_SEGUNDO)
  })
})

describe('carta do ato anterior no pedido', () => {
  async function preparoComDoisAtos() {
    const { raiz, pasta, git } = await preparar({ atos: [{ id: 'ato1', ultimoCapitulo: 'P01' }, { id: 'ato2', ultimoCapitulo: 'P02' }] })
    await writeFile(join(pasta, 'manuscrito', 'P02.md'), 'Parágrafo do segundo capítulo, com palavras para contar no teste.\n')
    return { raiz, pasta, git }
  }

  it('o pedido do Claude e o do segundo leitor trazem a carta do ato anterior, juntas', async () => {
    const { raiz, pasta } = await preparoComDoisAtos()
    await rodarAto(raiz, { 'claude:revisor de ato': [{ texto: parecerLimpo(CARTA_CLAUDE) }], 'agy:revisor de ato': [{ texto: parecerLimpo(CARTA_SEGUNDO) }] }, 'ato1')
    const { chamadas } = await rodarAto(raiz, { 'claude:revisor de ato': [{ texto: parecerLimpo(undefined, TRECHO_P02) }], 'agy:revisor de ato': [{ texto: parecerLimpo(undefined, TRECHO_P02) }] }, 'ato2')
    for (const cli of ['claude', 'agy']) {
      const pedido = chamadas.find((c) => c.cli === cli && c.papel === 'revisor de ato')!.usuario
      expect(pedido).toContain(`# Carta do ato anterior\n\nO escritor leu esta carta antes de escrever os capítulos deste ato.\n\n${CARTA_CLAUDE}\n\n${CARTA_SEGUNDO}`)
      expect(pedido.indexOf('# Carta do ato anterior')).toBeGreaterThan(pedido.indexOf('# Referências'))
    }
    expect(pasta).toBeTruthy()
  })

  it('o primeiro ato não tem carta anterior, e o pedido não ganha a seção', async () => {
    const { raiz } = await preparoComDoisAtos()
    const { chamadas } = await rodarAto(raiz, { 'claude:revisor de ato': [{ texto: parecerLimpo() }], 'agy:revisor de ato': [{ texto: parecerLimpo() }] }, 'ato1')
    for (const c of chamadas) expect(c.usuario).not.toContain('# Carta do ato anterior')
  })
})
