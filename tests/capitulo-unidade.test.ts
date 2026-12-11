// Workflow do capítulo sem servidor Inngest: o handler roda com um `step` falso que executa cada step na hora e guarda o
// que cada um devolve, e as CLIs são as falsas. Achado 5 da auditoria contra o Bun (06/12/2026).
import { join } from 'node:path'
import { readFile } from 'node:fs/promises'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { criarFuncaoCapitulo, montarDiagnosticoReescrita, validarIntimidade } from '../src/inngest/capitulo'
import { reservarRun } from '../src/inngest/runs'
import { conferirBaseFormal, conferirCorrecaoFormal } from '../src/livro/base-formal'
import { pedidoAuditor } from '../src/livro/pedidos'
import { instalarClisFalsas, type Roteiro } from './helpers/fake'
import { criarLivro, LIVRO, TEXTO_P02 } from './helpers/livro'
import { pastaTemp } from './helpers/tmp'

function handlerDoCapitulo() {
  let handler: ((ctx: unknown) => Promise<unknown>) | undefined
  criarFuncaoCapitulo({
    createFunction: (_config: unknown, fn: (ctx: unknown) => Promise<unknown>) => {
      handler = fn
      return {}
    },
  })
  return handler!
}

async function rodarCapitulo(sessaoId: string) {
  const saidas: Array<{ id: string; bytes: number; json: string }> = []
  const step = {
    run: async <T>(id: string, fn: () => Promise<T> | T) => {
      const valor = await fn()
      const json = JSON.stringify(valor ?? null)
      saidas.push({ id, bytes: Buffer.byteLength(json), json })
      return valor
    },
    sendEvent: async () => ({ ids: [] }),
  }
  const retorno = await handlerDoCapitulo()({ event: { data: { sessaoId, livro: LIVRO, capitulo: 'P02', modo: 'autonomo' } }, step, runId: `run-${sessaoId}` })
  return { retorno, saidas }
}

const parecerPass = { chapterId: 'P02', verdict: 'pass', findings: [], resolutions: [], sceneCoverage: [{ id: 'S2A', covered: true }, { id: 'S2B', covered: true }], continuity: { summary: 'r', facts: [], openThreads: [] } }
const parecerVozPass = { chapterId: 'P02', verdict: 'pass', findings: [], resolutions: [] }

let fakes: Awaited<ReturnType<typeof instalarClisFalsas>>
let pastaFakes = ''
const pathOriginal = process.env.PATH
async function prepararLivro(roteiro: Roteiro) {
  const raiz = await pastaTemp('capitulo-unidade')
  process.env.PLOT_LIVROS_DIR = join(raiz, 'livros')
  process.env.PLOT_DADOS_DIR = join(raiz, 'dados')
  await criarLivro(process.env.PLOT_LIVROS_DIR)
  pastaFakes = join(raiz, 'fakes')
  fakes = await instalarClisFalsas(pastaFakes, roteiro)
  process.env.PATH = `${fakes.bin}:${pathOriginal}`
}
beforeEach(() => undefined)
afterEach(() => {
  delete process.env.PLOT_LIVROS_DIR
  delete process.env.PLOT_DADOS_DIR
  process.env.PATH = pathOriginal
})

describe('estado do capítulo fora do Inngest (achado 5a)', () => {
  it('nenhum step devolve o dossiê: ele fica no SQLite do motor', async () => {
    await prepararLivro({
      'claude:escritor': [{ texto: TEXTO_P02 }],
      'claude:auditor factual': [{ json: parecerPass }],
      'claude:auditor de voz': [{ json: parecerVozPass }],
    })
    const run = await reservarRun({ tipo: 'capitulo', livro: LIVRO, capitulo: 'P02' })
    const { retorno, saidas } = await rodarCapitulo(run.sessaoId)
    expect((retorno as { decisao: string }).decisao).toBe('aceitar')
    // CANON-DO-TESTE e PLANO-DE-P02 só existem no dossiê: o auditor factual os recebe no prompt; o
    // escritor-agente os recebe no dossie.md da pasta de trabalho (o prompt só aponta o caminho).
    const chamadas = await fakes.chamadas()
    const factual = chamadas.find((c) => c.papel === 'auditor factual')!
    expect(factual.usuario).toContain('CANON-DO-TESTE')
    const escritas = chamadas.filter((c) => c.papel === 'escritor')
    expect(escritas.length).toBeGreaterThan(0)
    for (const c of escritas) {
      expect(c.args).toContain('--restricted')
      expect(c.cwd).toBeTruthy()
      const nucleo = await readFile(join(c.cwd!, 'dossie.md'), 'utf-8')
      expect(nucleo).toContain('CANON-DO-TESTE')
      expect(nucleo).toContain('PLANO-DE-P02')
      const indice = await readFile(join(c.cwd!, 'indice.md'), 'utf-8')
      expect(indice).toContain('manuscrito/P01.md')
    }
    const vozCall = chamadas.find((c) => c.papel === 'auditor de voz')!
    expect(vozCall.usuario).toContain('VOZ-DO-TESTE')
    expect(vozCall.usuario).not.toContain('CANON-DO-TESTE')
    for (const s of saidas) {
      expect(s.json, `step ${s.id}`).not.toContain('CANON-DO-TESTE')
      expect(s.json, `step ${s.id}`).not.toContain('PLANO-DE-P02')
      if (s.id.startsWith('gravar-')) {
        expect(s.json, `step ${s.id} não devolve prosa`).not.toContain('Remi abriu a janela')
      }
    }
  })
})

describe('base formal e teto coerentes (achados 5b e 5c)', () => {
  it('a intimidade aceita o texto acima do máximo nominal dentro da tolerância do aceite, e recusa a base formal nas linhas que mudou', () => {
    const original = 'Um dois três quatro cinco.'
    const maior = `${original}\n\nSeis sete oito nove dez onze doze treze.`
    // Máximo nominal 10, aceito até 13 (maximoAceitoAutonomo): 13 palavras passam.
    expect(validarIntimidade(maior, original, 13, 'pt-BR')).toEqual({ ok: true })
    expect(validarIntimidade(`${original}\n\nSeis sete; oito nove.`, original, 13, 'pt-BR')).toMatchObject({ ok: false, retry: true, motivo: expect.stringMatching(/ponto e vírgula/) })
    // A linha que já estava no original não conta (só as linhas que a intimidade mudou).
    expect(validarIntimidade('Um; dois.\n\nTrês quatro.', 'Um; dois.', 13, 'pt-BR')).toEqual({ ok: true })
  })

  it('o pedido do auditor confere a base formal no idioma do livro, não em pt-BR fixo', () => {
    const dossie = (idioma: string) => `# Capítulo\n\nID: P02\nIdioma do livro: ${idioma}\n\n# VOZ\n\nv`
    const candidato = 'He looked at the door.\n\n— Wait, he said.'
    expect(pedidoAuditor(dossie('en-US'), candidato, undefined)).toMatch(/marcador de fala/)
    expect(pedidoAuditor(dossie('pt-BR'), candidato, undefined)).not.toMatch(/marcador de fala/)
  })

  it('o diagnóstico da reescrita cita a base formal que travou o aceite', () => {
    const carta = { texto: 'Ele abriu a porta; saiu.', rodada: 1, noCiclo: 1, parecer: { ...parecerPass, verdict: 'pass' as const }, pendencias: [], alteradoDepoisDoParecer: false, arquivos: [] }
    const diagnostico = montarDiagnosticoReescrita(carta as never, { min: 1, max: 100 }, 'pt-BR')
    expect(diagnostico).toMatch(/Base formal violada/)
    expect(diagnostico).toContain('Ele abriu a porta; saiu.')
  })

  it('pré-confere a base formal do escritor antes da auditoria e pede a correção das linhas (Bun, entrega.js:38-67)', async () => {
    const comDefeito = TEXTO_P02.replace('antes de falar com ninguém no cais,', 'antes de falar com ninguém no cais;')
    await prepararLivro({
      'claude:escritor': [{ texto: comDefeito }, { texto: TEXTO_P02 }],
      'claude:auditor factual': [{ json: parecerPass }],
      'claude:auditor de voz': [{ json: parecerVozPass }],
    })
    const run = await reservarRun({ tipo: 'capitulo', livro: LIVRO, capitulo: 'P02' })
    const { retorno } = await rodarCapitulo(run.sessaoId)
    expect((retorno as { decisao: string }).decisao).toBe('aceitar')
    const chamadas = await fakes.chamadas()
    expect(chamadas.map((c) => c.papel)).toEqual(['escritor', 'escritor', 'auditor factual', 'auditor de voz', 'registrador'])
    expect(chamadas[1]!.usuario).toContain('# Base formal violada')
    expect(chamadas[1]!.usuario).toMatch(/ponto e vírgula/)
    expect(chamadas[2]!.usuario).toContain(TEXTO_P02)
  })

  // Segunda auditoria contra o Bun, achado 1: no Bun o escritor editava o arquivo (entrega.js:38-67, "corrija com Edit");
  // aqui ele devolve o texto inteiro, e uma resposta só com o parágrafo corrigido apagava o capítulo.
  it('recusa a correção formal que devolve só o parágrafo corrigido e manda o motivo na tentativa seguinte', async () => {
    const comDefeito = TEXTO_P02.replace('antes de falar com ninguém no cais,', 'antes de falar com ninguém no cais;')
    const soOParagrafo = TEXTO_P02.split('\n\n')[0]!
    await prepararLivro({
      'claude:escritor': [{ texto: comDefeito }, { texto: soOParagrafo }, { texto: soOParagrafo }],
      'claude:auditor factual': [{ json: parecerPass }],
      'claude:auditor de voz': [{ json: parecerVozPass }],
    })
    const run = await reservarRun({ tipo: 'capitulo', livro: LIVRO, capitulo: 'P02' })
    await rodarCapitulo(run.sessaoId).catch(() => undefined)
    const chamadas = await fakes.chamadas()
    expect(chamadas.slice(0, 5).map((c) => c.papel)).toEqual(['escritor', 'escritor', 'escritor', 'auditor factual', 'auditor de voz'])
    // Os auditores recebem o capítulo inteiro (com o defeito apontado), não o parágrafo solto.
    expect(chamadas[3]!.usuario).toContain(comDefeito)
    expect(chamadas[4]!.usuario).toContain(comDefeito)
    // A segunda tentativa não é o mesmo pedido: leva o motivo da recusa.
    expect(chamadas[2]!.usuario).not.toBe(chamadas[1]!.usuario)
    expect(chamadas[2]!.usuario).toMatch(/tentativa anterior/i)
  })

  it('sem melhora na primeira tentativa, a segunda leva as violações que restam e o aviso, não o mesmo pedido', async () => {
    const comDefeito = TEXTO_P02.replace('antes de falar com ninguém no cais,', 'antes de falar com ninguém no cais;')
    await prepararLivro({
      'claude:escritor': [{ texto: comDefeito }, { texto: comDefeito }, { texto: TEXTO_P02 }],
      'claude:auditor factual': [{ json: parecerPass }],
      'claude:auditor de voz': [{ json: parecerVozPass }],
    })
    const run = await reservarRun({ tipo: 'capitulo', livro: LIVRO, capitulo: 'P02' })
    const { retorno } = await rodarCapitulo(run.sessaoId)
    expect((retorno as { decisao: string }).decisao).toBe('aceitar')
    const chamadas = await fakes.chamadas()
    expect(chamadas.map((c) => c.papel)).toEqual(['escritor', 'escritor', 'escritor', 'auditor factual', 'auditor de voz', 'registrador'])
    expect(chamadas[2]!.usuario).not.toBe(chamadas[1]!.usuario)
    expect(chamadas[2]!.usuario).toMatch(/tentativa anterior/i)
    expect(chamadas[2]!.usuario).toMatch(/ponto e vírgula/)
    expect(chamadas[3]!.usuario).toContain(TEXTO_P02)
  })
})

describe('guarda de preservação da correção formal (segunda auditoria, achado 1)', () => {
  const original = ['Linha boa um.', 'Linha ruim; com defeito.', 'Linha boa três.'].join('\n\n')
  const ocorrencias = conferirBaseFormal(original)
  it('aceita a troca só da linha apontada, com ou sem quebra de linha no fim', () => {
    expect(conferirCorrecaoFormal(original, original.replace('ruim; com', 'ruim, com'), ocorrencias)).toBeUndefined()
    expect(conferirCorrecaoFormal(`${original}\n`, `${original.replace('ruim; com', 'ruim, com')}  \n\n`, ocorrencias)).toBeUndefined()
    expect(conferirCorrecaoFormal(original, `${original.replace('ruim; com', 'ruim, com')}\n`, ocorrencias)).toBeUndefined()
  })
  it('recusa texto truncado, linha não apontada mexida e linha apagada', () => {
    expect(conferirCorrecaoFormal(original, 'Linha ruim, com defeito.', ocorrencias)).toMatch(/linha/)
    expect(conferirCorrecaoFormal(original, original.replace('ruim; com', 'ruim, com').replace('boa um', 'boa 1'), ocorrencias)).toMatch(/linha 1/)
    expect(conferirCorrecaoFormal(original, original.replace('Linha ruim; com defeito.', ''), ocorrencias)).toMatch(/apag/)
  })
})
