// Aplicação dos erros de um parecer de ato, sem servidor Inngest: o handler da revisão de ato roda com um `step` falso
// que executa cada step na hora e guarda o que ele devolve; o agy e o claude são as CLIs falsas. Segunda auditoria
// contra o Bun (07/12/2026), achado 3.
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { criarFuncaoRevisaoDeAto } from '../src/inngest/revisao-de-ato'
import { reservarRun } from '../src/inngest/runs'
import { lerDefinicao, lerTexto, montarDossie } from '../src/livro/livro'
import { contarPalavras } from '../src/livro/revisao'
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

async function rodarAto(roteiro: Roteiro, memorizado: Record<string, () => Promise<unknown>> = {}) {
  const raiz = await pastaTemp('aplicacao-ato')
  process.env.PLOT_LIVROS_DIR = join(raiz, 'livros')
  process.env.PLOT_DADOS_DIR = join(raiz, 'dados')
  const livro = await criarLivro(process.env.PLOT_LIVROS_DIR, { atos: [{ id: 'ato1', ultimoCapitulo: 'P01' }] })
  const fakes = await instalarClisFalsas(join(raiz, 'fakes'), roteiro)
  process.env.PATH = `${fakes.bin}:${pathOriginal}`
  const saidas: Array<{ id: string; json: string }> = []
  const step = {
    run: async <T>(id: string, fn: () => Promise<T> | T) => {
      const valor = (memorizado[id] ? await memorizado[id]() : await fn()) as T
      saidas.push({ id, json: JSON.stringify(valor ?? null) })
      return valor
    },
    sendEvent: async () => ({ ids: [] }),
  }
  let fn: ((ctx: unknown) => Promise<unknown>) | undefined
  criarFuncaoRevisaoDeAto({ createFunction: (_c: unknown, f: (ctx: unknown) => Promise<unknown>) => ((fn = f), {}) })
  const run = await reservarRun({ tipo: 'revisao-de-ato', livro: LIVRO })
  const retorno = await fn!({ event: { data: { sessaoId: run.sessaoId, livro: LIVRO, ato: 'ato1', aplicar: true } }, step, runId: `run-${run.sessaoId}` })
  const p01 = await readFile(join(livro.pasta, 'manuscrito', 'P01.md'), 'utf-8')
  return { retorno, saidas, p01, chamadas: await fakes.chamadas() }
}

const parecerDeAto = (trecho: string) =>
  ['## Veredito', 'Um erro em P01.', '', '## Macro', 'ok', '', secaoDimensoes('Remi conferiu o guindaste'), '## Micro', '', '### P01', '- **Capítulo:** P01', `- **Trecho:** "${trecho}"`, '- **Problema:** contra o cânone', '- **Gravidade:** erro', '- **Sugestão:** corrija', ''].join('\n')

const auditorPass = {
  chapterId: 'P01', verdict: 'pass', findings: [], resolutions: [{ findingId: 'ATO-ato1-v1-01', status: 'resolved' }],
  sceneCoverage: [{ id: 'S1A', covered: true }, { id: 'S1B', covered: true }],
  continuity: { summary: 'r', facts: [], openThreads: [] },
  changedSpanChecks: [{ spanId: 'T001', status: 'finding', findingId: 'ATO-ato1-v1-01' }],
}
// O parágrafo 2 do livro de teste tem dois-pontos antigo; a base formal confere a linha que muda inteira, como o Bun.
const P3 = 'Parágrafo 3 do primeiro capítulo, com algumas palavras'
const edicao = (antes: string, depois: string) => ({ json: { edicoes: [{ findingId: 'ATO-ato1-v1-01', antes, depois }], blockers: [] } })

describe('aplicação de ato (segunda auditoria contra o Bun, achado 3)', () => {
  it('(a) nenhum step devolve o dossiê do capítulo corrigido: ele fica no SQLite do motor', async () => {
    const { retorno, saidas, chamadas } = await rodarAto({
      'claude:revisor de ato': [{ texto: parecerDeAto(P3) }],
      'claude:revisor': [edicao(P3, 'Parágrafo 3 do primeiro capítulo, com poucas palavras')],
      'claude:auditor': [{ json: auditorPass }],
    })
    expect(retorno).toMatchObject({ resultado: 'concluido', aprovadoLimpo: true })
    // O revisor e o auditor receberam o dossiê (o revisor de ato lê a pasta do livro, sem dossiê) (CANON-DO-TESTE só existe nele); nenhum step o devolve.
    expect(chamadas.filter((c) => c.cli === 'claude' && c.papel !== 'revisor de ato').every((c) => c.usuario.includes('CANON-DO-TESTE'))).toBe(true)
    for (const s of saidas) expect(s.json, `step ${s.id}`).not.toContain('CANON-DO-TESTE')
  })

  it('(b) a correção que viola a base formal nas linhas que mudou volta ao revisor, e só a limpa é promovida', async () => {
    const { retorno, p01, chamadas } = await rodarAto({
      'claude:revisor de ato': [{ texto: parecerDeAto(P3) }],
      'claude:revisor': [edicao(P3, 'Parágrafo 3 do primeiro capítulo; com poucas palavras'), edicao(P3, 'Parágrafo 3 do primeiro capítulo, com poucas palavras')],
      'claude:auditor': [{ json: auditorPass }],
    })
    expect(retorno).toMatchObject({ resultado: 'concluido', aprovadoLimpo: true })
    expect(p01).toContain('Parágrafo 3 do primeiro capítulo, com poucas palavras para contar.')
    expect(p01).not.toContain(';')
    const revisor = chamadas.filter((c) => c.papel === 'revisor')
    expect(revisor).toHaveLength(2)
    expect(revisor[1]!.usuario).toMatch(/ponto e vírgula/)
  })

  it('(c) um corte legítimo abaixo do mínimo não derruba o lote: vira aviso, e a correção é promovida', async () => {
    const corte = [3, 4, 5].map((n) => `Parágrafo ${n} do primeiro capítulo, com algumas palavras para contar.`).join('\n\n')
    const { retorno, p01, chamadas } = await rodarAto({
      'claude:revisor de ato': [{ texto: parecerDeAto('Parágrafo 4 do primeiro capítulo') }],
      'claude:revisor': [edicao(corte, 'Parágrafo 3 do primeiro capítulo.')],
      'claude:auditor': [{ json: auditorPass }],
    })
    expect(contarPalavras(p01)).toBeLessThan(40) // o mínimo da faixa do livro de teste
    expect(p01).not.toContain('Parágrafo 4 do primeiro capítulo')
    expect(retorno).toMatchObject({ resultado: 'concluido', aprovadoLimpo: true, pendencias: [] })
    expect((retorno as { avisos: string[] }).avisos.join('\n')).toMatch(/P01.*abaixo do mínimo|abaixo do mínimo.*P01/)
    // O revisor não é avisado de piso: a extensão não é motivo de correção.
    expect(chamadas.find((c) => c.papel === 'revisor')!.usuario).not.toMatch(/não pode ficar abaixo/)
  })

  it('(a) a run antiga, com o dossiê inteiro no step memorizado e nada em plot_dossies, continua lendo dele', async () => {
    const antigo = async () => {
      const { capitulo } = await lerDefinicao(LIVRO, 'P01')
      return { textoOriginal: await lerTexto(LIVRO, capitulo.outputPath), dossie: await montarDossie(LIVRO, 'P01') }
    }
    const { retorno, p01 } = await rodarAto(
      {
        'claude:revisor de ato': [{ texto: parecerDeAto(P3) }],
        'claude:revisor': [edicao(P3, 'Parágrafo 3 do primeiro capítulo, com poucas palavras')],
        'claude:auditor': [{ json: auditorPass }],
      },
      { 'preparo-aplicacao-v1-P01': antigo },
    )
    expect(retorno).toMatchObject({ resultado: 'concluido', aprovadoLimpo: true })
    expect(p01).toContain('com poucas palavras para contar.')
  })
})

// Registrador da memória (07/12/2026): a correção de ato regrava o capítulo, e a continuidade dele sai do registrador,
// como no aceite; o fato fora do CANON vai para fatos-novos.md.
describe('registrador da memória na aplicação de ato', () => {
  it('grava a continuidade do registrador e o fato fora do CANON do texto corrigido', async () => {
    const novo = 'Parágrafo 3 do primeiro capítulo, com a irmã de Remi, mais nova que ele'
    const registro = {
      summary: 'do registrador',
      facts: [{ id: 'F-P01-01', statement: 'Remi tem uma irmã mais nova.', status: 'active', quote: 'a irmã de Remi, mais nova que ele', foraDoCanon: true }],
      openThreads: [],
    }
    const { retorno, p01, chamadas } = await rodarAto({
      'claude:revisor de ato': [{ texto: parecerDeAto(P3) }],
      'claude:revisor': [edicao(P3, novo)],
      'claude:auditor': [{ json: auditorPass }],
      'claude:registrador': [{ json: registro }],
    })
    expect(retorno).toMatchObject({ resultado: 'concluido', aprovadoLimpo: true })
    expect(p01).toContain(novo)
    const pasta = join(process.env.PLOT_LIVROS_DIR!, LIVRO)
    const continuidade = JSON.parse(await readFile(join(pasta, 'continuidade.json'), 'utf-8'))
    expect(continuidade.capitulos.find((c: { chapterId: string }) => c.chapterId === 'P01').continuity.summary).toBe('do registrador')
    expect(await readFile(join(pasta, 'fatos-novos.md'), 'utf-8')).toContain('## P01')
    expect(chamadas.filter((c) => c.papel === 'registrador')).toHaveLength(1)
  })
})
