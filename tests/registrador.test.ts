// (claude Sonnet) devolve o delta de continuidade do capítulo inteiro, com todos os fatos que o texto estabelece, inclusive
// os que o CANON não traz. Esses vão também para `fatos-novos.md`, para o autor decidir. Caso real: o P01 da prova de 07/12
// diz que Dora é "mais nova que ele", o CANON não diz, e o auditor não o registrou.
import { execFileSync } from 'node:child_process'
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { criarFuncaoCapitulo } from '../src/inngest/capitulo'
import { reservarRun } from '../src/inngest/runs'
import { ARQUIVO_DE_CONTINUIDADE, gravarFatosNovos, lerContinuidade, pastaDoLivro, promover, promoverComFatosNovos, promoverCorrecaoDeAto } from '../src/livro/livro'
import { quemRegistrouOAceite, validarRegistro } from '../src/livro/validacao'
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
  const step = {
    run: async <T>(_id: string, fn: () => Promise<T> | T) => fn(),
    sendEvent: async () => ({ ids: [] }),
  }
  return (await handlerDoCapitulo()({ event: { data: { sessaoId, livro: LIVRO, capitulo: 'P02', modo: 'autonomo' } }, step, runId: `run-${sessaoId}` })) as {
    decisao: string
    avisos?: string[]
  }
}

const INVENTADO = 'Dália, a irmã de Remi, mais nova que ele'
const TEXTO = `${TEXTO_P02}\n\nNa ponta do cais esperava ${INVENTADO}, com o mesmo jeito de entortar a boca quando achava graça.`

const factoDoAuditor = { id: 'F-P02-01', statement: 'Remi conta os volumes duas vezes.', status: 'active', quote: 'contou os volumes duas vezes' }
const parecerPass = {
  chapterId: 'P02',
  verdict: 'pass',
  findings: [],
  resolutions: [],
  sceneCoverage: [{ id: 'S2A', covered: true }, { id: 'S2B', covered: true }],
  continuity: { summary: 'do auditor', facts: [factoDoAuditor], openThreads: [] },
}
const parecerVozPass = { chapterId: 'P02', verdict: 'pass', findings: [], resolutions: [] }
const registro = {
  summary: 'do registrador',
  facts: [
    factoDoAuditor,
    { id: 'F-P02-02', statement: 'Dália é irmã de Remi e mais nova que ele.', status: 'active', quote: INVENTADO, kind: 'personagem', foraDoCanon: true },
  ],
  openThreads: [],
}

let fakes: Awaited<ReturnType<typeof instalarClisFalsas>>
const pathOriginal = process.env.PATH
async function prepararLivro(roteiro: Roteiro) {
  const raiz = await pastaTemp('registrador')
  process.env.PLOT_LIVROS_DIR = join(raiz, 'livros')
  process.env.PLOT_DADOS_DIR = join(raiz, 'dados')
  await criarLivro(process.env.PLOT_LIVROS_DIR)
  fakes = await instalarClisFalsas(join(raiz, 'fakes'), roteiro)
  process.env.PATH = `${fakes.bin}:${pathOriginal}`
}
afterEach(() => {
  delete process.env.PLOT_LIVROS_DIR
  delete process.env.PLOT_DADOS_DIR
  process.env.PATH = pathOriginal
})

async function continuidadeDoP02() {
  const arquivo = JSON.parse(await readFile(join(pastaDoLivro(LIVRO), 'continuidade.json'), 'utf-8'))
  return arquivo.capitulos.find((c: { chapterId: string }) => c.chapterId === 'P02').continuity
}

describe('registrador da memória', () => {
  it('o fato que o texto inventa e o CANON não traz entra na continuidade e em fatos-novos.md', async () => {
    await prepararLivro({
      'claude:escritor': [{ texto: TEXTO }],
      'claude:auditor factual': [{ json: parecerPass }],
      'claude:auditor de voz': [{ json: parecerVozPass }],
      'claude:registrador': [{ json: registro }],
    })
    const run = await reservarRun({ tipo: 'capitulo', livro: LIVRO, capitulo: 'P02' })
    const retorno = await rodarCapitulo(run.sessaoId)
    expect(retorno.decisao).toBe('aceitar')

    const continuidade = await continuidadeDoP02()
    expect(continuidade.summary).toBe('do registrador')
    expect(continuidade.facts.map((f: { quote: string }) => f.quote)).toContain(INVENTADO)

    const fatosNovos = await readFile(join(pastaDoLivro(LIVRO), 'fatos-novos.md'), 'utf-8')
    expect(fatosNovos).toContain('## P02')
    expect(fatosNovos).toContain('Dália é irmã de Remi e mais nova que ele.')
    expect(fatosNovos).toContain(`"${INVENTADO}"`)
    expect(fatosNovos).not.toContain('Remi conta os volumes duas vezes.')

    // Uma chamada, no Sonnet, com CANON, VOZ e o texto final; sem o plano (não leva o dossiê inteiro).
    const chamadas = (await fakes.chamadas()).filter((c) => c.papel === 'registrador')
    expect(chamadas).toHaveLength(1)
    expect(chamadas[0]!.args[chamadas[0]!.args.indexOf('--model') + 1]).toBe('sonnet')
    expect(chamadas[0]!.usuario).toContain('CANON-DO-TESTE')
    expect(chamadas[0]!.usuario).toContain('VOZ-DO-TESTE')
    expect(chamadas[0]!.usuario).toContain(TEXTO)
    expect(chamadas[0]!.usuario).not.toContain('PLANO-DE-P02')
  })

  it('se o registrador erra a citação duas vezes, grava a continuidade do auditor e avisa', async () => {
    const ruim = { ...registro, facts: [{ ...registro.facts[1], quote: 'trecho que não está no capítulo' }] }
    await prepararLivro({
      'claude:escritor': [{ texto: TEXTO }],
      'claude:auditor factual': [{ json: parecerPass }],
      'claude:auditor de voz': [{ json: parecerVozPass }],
      'claude:registrador': [{ json: ruim }, { json: ruim }],
    })
    const run = await reservarRun({ tipo: 'capitulo', livro: LIVRO, capitulo: 'P02' })
    const retorno = await rodarCapitulo(run.sessaoId)
    expect(retorno.decisao).toBe('aceitar')
    expect((await continuidadeDoP02()).summary).toBe('do auditor')
    expect(retorno.avisos?.some((a) => a.includes('registrador'))).toBe(true)
    expect((await fakes.chamadas()).filter((c) => c.papel === 'registrador')).toHaveLength(2)
  })
})

describe('fatos-novos.md e validação do registro', () => {
  const fato = (id: string, statement: string, quote: string, foraDoCanon?: boolean) => ({ id, statement, status: 'active' as const, quote, ...(foraDoCanon ? { foraDoCanon } : {}) })
  it('acumula por capítulo, troca a seção do capítulo regravado e tira a do capítulo sem fato novo', async () => {
    await prepararLivro({})
    const caminho = join(pastaDoLivro(LIVRO), 'fatos-novos.md')
    await gravarFatosNovos(LIVRO, 'P01', { summary: '', facts: [fato('F-P01-01', 'Um.', 'um', true), fato('F-P01-02', 'Do CANON.', 'dois')], openThreads: [] })
    await gravarFatosNovos(LIVRO, 'P02', { summary: '', facts: [fato('F-P02-01', 'Dois.', 'tres', true)], openThreads: [] })
    await gravarFatosNovos(LIVRO, 'P01', { summary: '', facts: [fato('F-P01-03', 'Outro.', 'quatro', true)], openThreads: [] })
    let texto = await readFile(caminho, 'utf-8')
    expect(texto).toContain('## P02')
    expect(texto).toContain('Outro.')
    expect(texto).not.toContain('Um.')
    expect(texto).not.toContain('Do CANON.')
    expect(texto.match(/^## P01$/gmu)).toHaveLength(1)
    await gravarFatosNovos(LIVRO, 'P02', { summary: '', facts: [], openThreads: [] })
    texto = await readFile(caminho, 'utf-8')
    expect(texto).not.toContain('## P02')
    expect(texto).toContain('## P01')
  })

  it('recusa citação fora do texto, transição inválida e item da continuidade anterior que sumiu', () => {
    const acumulada = { throughChapterOrder: 0, facts: [], openThreads: [], closedThreads: [], commitments: [] }
    const delta = { summary: '', facts: [fato('F-1', 'x', 'não está')], openThreads: [{ id: 'T-1', description: 'd', status: 'advanced' as const, evidence: 'Remi abriu' }] }
    const erros = validarRegistro({ delta, candidato: TEXTO, acumulada, continuidadeAnterior: { summary: '', facts: [fato('F-0', 'y', 'Lior esperava junto ao portão')], openThreads: [] } })
    expect(erros.join('\n')).toMatch(/fato F-1: a citação não está no capítulo/)
    expect(erros.join('\n')).toMatch(/Fio com ID desconhecido/)
    expect(erros.join('\n')).toMatch(/o fato F-0, que o aceite do capítulo registrou, sumiu/)
    expect(validarRegistro({ delta: { summary: '', facts: [fato('F-2', 'x', INVENTADO, true)], openThreads: [] }, candidato: TEXTO, acumulada })).toEqual([])
  })

  it('o aviso de item que sumiu nomeia quem registrou a continuidade aceita, e o aceite grava quem foi', async () => {
    await prepararLivro({})
    const acumulada = { throughChapterOrder: 0, facts: [], openThreads: [], closedThreads: [], commitments: [] }
    const anterior = { summary: '', facts: [fato('F-0', 'y', 'Lior esperava junto ao portão')], openThreads: [] }
    const delta = { summary: '', facts: [fato('F-2', 'x', INVENTADO, true)], openThreads: [] }
    const sumiu = (registradoPor?: 'registrador' | 'auditor') =>
      validarRegistro({ delta, candidato: TEXTO, acumulada, continuidadeAnterior: anterior, anteriorRegistradaPor: quemRegistrouOAceite(registradoPor) }).join('\n')
    expect(sumiu('registrador')).toMatch(/o fato F-0, que o registrador da memória registrou, sumiu/)
    expect(sumiu('auditor')).toMatch(/o fato F-0, que o auditor registrou, sumiu/)
    expect(sumiu('registrador')).not.toMatch(/auditoria anterior/)

    // O continuidade.json guarda quem registrou, que é de onde a aplicação de ato tira o nome.
    await promover(LIVRO, 'P02', TEXTO, delta, [], 'registrador')
    expect((await lerContinuidade(LIVRO)).find((c) => c.chapterId === 'P02')?.registradoPor).toBe('registrador')
  })

  it('se a promoção da correção de ato falha, fatos-novos.md volta ao que era e nada fica fora do commit', async () => {
    await prepararLivro({})
    const pasta = pastaDoLivro(LIVRO)
    const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=teste', '-c', 'user.email=teste@localhost', ...args], { cwd: pasta, stdio: 'pipe' }).toString()
    // P02 aceito usa F-CHAVE de P01: a correção de P01 que o omite quebra a continuidade global e não pode ser promovida.
    const p01 = await readFile(join(pasta, 'manuscrito/P01.md'), 'utf-8')
    await writeFile(join(pasta, 'manuscrito/P02.md'), `${TEXTO}\n`)
    const aceitos = [
      { chapterId: 'P01', order: 1, continuity: { summary: 'P01', facts: [fato('F-CHAVE', 'Lanterna no cais.', 'a lanterna do cais')], openThreads: [] } },
      { chapterId: 'P02', order: 2, continuity: { summary: 'P02', facts: [{ ...fato('F-CHAVE', 'Lanterna apagada.', 'contou os volumes duas vezes'), status: 'superseded' }], openThreads: [] } },
    ]
    await writeFile(join(pasta, ARQUIVO_DE_CONTINUIDADE), `${JSON.stringify({ versao: 1, capitulos: aceitos }, null, 2)}\n`)
    git('add', '-A')
    git('commit', '-q', '-m', 'P02 aceito')
    const correcao = { summary: 'P01 corrigido', facts: [fato('F-P01-09', 'Remi tem um cão.', 'Parágrafo 2 do primeiro capítulo', true)], openThreads: [] }
    const tentar = () =>
      promoverComFatosNovos(LIVRO, 'P01', correcao, (fatosNovos) =>
        promoverCorrecaoDeAto(LIVRO, 'livro', 'P01', p01, correcao, fatosNovos ? [fatosNovos] : [], 'registrador'),
      )
    const caminho = join(pasta, 'fatos-novos.md')

    // Sem fatos-novos.md antes: a falha não deixa o arquivo.
    await expect(tentar()).rejects.toThrow(/F-CHAVE/)
    await expect(readFile(caminho, 'utf-8')).rejects.toThrow(/ENOENT/)
    expect(git('status', '--porcelain')).toBe('')

    // Com fatos-novos.md já comitado (seção de P02): a falha devolve o conteúdo de antes.
    await gravarFatosNovos(LIVRO, 'P02', { summary: '', facts: [fato('F-P02-01', 'Dália é irmã de Remi.', INVENTADO, true)], openThreads: [] })
    git('add', '-A')
    git('commit', '-q', '-m', 'fatos novos de P02')
    const antes = await readFile(caminho, 'utf-8')
    await expect(tentar()).rejects.toThrow(/F-CHAVE/)
    expect(await readFile(caminho, 'utf-8')).toBe(antes)
    expect(git('status', '--porcelain')).toBe('')
  })
})
