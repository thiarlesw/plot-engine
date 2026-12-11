// Fase 1 (livro inteiro): testes de integração do modo autônomo no Inngest
// (autopromoção em pass, reauditoria após 2ª revisão + releitura integral,
// 1 reescrita limpa com diagnóstico, pausa em blocked ou após esgotar a reescrita limpa).
// Nenhuma chamada real a claude/agy: somente CLIs falsas com contagem exata por papel.
import { fileURLToPath } from 'node:url'
import { execFileSync, spawn, type ChildProcess } from 'node:child_process'
import { access, mkdir, open, readFile, rm, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { setTimeout as dormir } from 'node:timers/promises'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { pastaDeDados } from '../../src/config'
import { exigirAmbienteDeTesteLimpo } from './guarda-integracao'
import { instalarClisFalsas } from '../helpers/fake'
import { TEXTO_P02 } from '../helpers/livro'
import { pastaTemp } from '../helpers/tmp'
import { contar, esperarConexaoInngest, lerChamadas, reiniciarFakes } from './helpers'

const RAIZ = fileURLToPath(new URL('../../', import.meta.url))
const CLI = join(RAIZ, 'node_modules/.bin/inngest-cli')
const CHAVE = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef'
const APP = 'http://127.0.0.1:4112'

let raiz = ''
let fakes = ''
let dados = ''
let livros = ''
let sqlite = ''
let logs = ''
let servidor: ChildProcess | undefined
let app: ChildProcess | undefined
let seqLivro = 0

async function esperarHttp(url: string, timeoutMs = 30_000): Promise<void> {
  const inicio = Date.now()
  while (Date.now() - inicio < timeoutMs) {
    try {
      const r = await fetch(url)
      if (r.ok) return
    } catch {}
    await dormir(200)
  }
  throw new Error(`HTTP não respondeu: ${url}`)
}

async function parar(filho: ChildProcess | undefined, sinal: NodeJS.Signals = 'SIGTERM'): Promise<void> {
  if (!filho?.pid || filho.exitCode !== null || filho.signalCode !== null) return
  const saida = new Promise<void>((resolve) => filho.once('exit', () => resolve()))
  filho.kill(sinal)
  await Promise.race([
    saida,
    dormir(10_000).then(() => {
      if (filho.exitCode === null && filho.signalCode === null) filho.kill('SIGKILL')
    }),
  ])
  await saida
}

function ambienteApp() {
  return {
    PATH: join(fakes, 'bin') + ':/usr/bin:/bin',
    HOME: process.env.HOME ?? '',
    PLOT_DADOS_DIR: dados,
    PLOT_LIVROS_DIR: livros,
    INNGEST_DEV: '1',
    INNGEST_BASE_URL: 'http://127.0.0.1:8288',
    INNGEST_EVENT_KEY: 'prova-local',
    INNGEST_SIGNING_KEY: CHAVE,
  }
}

async function subirInngest(): Promise<void> {
  servidor = spawn(
    CLI,
    ['start', '--host', '127.0.0.1', '--port', '8288', '--sqlite-dir', sqlite, '--signing-key', CHAVE, '--event-key', 'prova-local'],
    { cwd: RAIZ, stdio: ['ignore', 'pipe', 'pipe'] },
  )
  const log = await open(join(logs, 'inngest.log'), 'a')
  servidor.stdout?.on('data', (b: Buffer) => { void log.appendFile(b).catch(() => {}) })
  servidor.stderr?.on('data', (b: Buffer) => { void log.appendFile(b).catch(() => {}) })
  servidor.once('exit', () => { void log.close().catch(() => {}) })
  await esperarHttp('http://127.0.0.1:8288/health')
}

async function subirApp(): Promise<void> {
  app = spawn(process.execPath, ['dist/main.js'], {
    cwd: RAIZ,
    env: ambienteApp(),
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  const log = await open(join(logs, 'app.log'), 'a')
  app.stdout?.on('data', (b: Buffer) => { void log.appendFile(b).catch(() => {}) })
  app.stderr?.on('data', (b: Buffer) => { void log.appendFile(b).catch(() => {}) })
  app.once('exit', () => { void log.close().catch(() => {}) })
  await esperarHttp(`${APP}/plot/saude`)
  await esperarConexaoInngest(APP)
}

async function http(metodo: string, rota: string, corpo?: unknown) {
  const r = await fetch(`${APP}${rota}`, {
    method: metodo,
    headers: metodo === 'GET' ? {} : { 'content-type': 'application/json' },
    body: corpo === undefined ? undefined : JSON.stringify(corpo),
  })
  return { status: r.status, corpo: (await r.json()) as Record<string, any> }
}

const get = (rota: string) => http('GET', rota)
const post = (rota: string, corpo?: unknown) => http('POST', rota, corpo ?? {})

async function esperarRunEstado(runId: string, estados: string | string[], timeoutMs = 45_000): Promise<Record<string, any>> {
  const alvos = Array.isArray(estados) ? estados : [estados]
  const inicio = Date.now()
  let ultimo: Record<string, any> | undefined
  while (Date.now() - inicio < timeoutMs) {
    const r = await get(`/plot/runs/${runId}`)
    if (r.status === 200) {
      ultimo = r.corpo
      if (alvos.includes(String(r.corpo.estado))) return r.corpo
    }
    await dormir(150)
  }
  throw new Error(`run ${runId} não atingiu ${alvos.join('|')}; último estado: ${JSON.stringify(ultimo)}`)
}

async function criarLivroNovo(opcoes: { atos?: unknown[]; wordRange?: { min: number; max: number } } = {}) {
  seqLivro++
  const id = `livro-auto-${seqLivro}`
  const pasta = join(livros, id)
  const escrever = async (relativo: string, texto: string) => {
    await mkdir(dirname(join(pasta, relativo)), { recursive: true })
    await writeFile(join(pasta, relativo), texto)
  }
  const caps = [
    { id: 'P01', order: 1 },
    { id: 'P02', order: 2 },
  ].map((c) => ({
    id: c.id,
    order: c.order,
    title: `Titulo ${c.id}`,
    pov: 'Remi',
    wordRange: opcoes.wordRange ?? { min: 40, max: 400 },
    sceneIds: [`S${c.order}A`, `S${c.order}B`],
    plan: [
      { path: 'planejamento/CONCEPCAO.md' },
      { path: 'planejamento/MAPA.md', section: `### Capítulo 0${c.order} (${c.id})` },
    ],
    voiceRefs: [{ path: 'VOZ.md' }],
    outputPath: `manuscrito/${c.id}.md`,
  }))
  await escrever(
    'livro.json',
    JSON.stringify({
      language: 'pt-BR',
      chapters: caps,
      ...(opcoes.atos ? { atos: opcoes.atos } : {}),
    }),
  )
  await escrever('VOZ.md', '# Voice\n\nVOZ-DO-TESTE: frases curtas, primeira pessoa.\n')
  await escrever('CANON.md', '# Canon\n\nCANON-DO-TESTE: o cais fica na doca nove.\n')
  await escrever('planejamento/CONCEPCAO.md', '# Concepção\n\nCONCEPCAO-DO-TESTE.\n')
  await escrever(
    'planejamento/MAPA.md',
    [
      '# Mapa',
      '### Capítulo 01 (P01)',
      'S1A e S1B.',
      '### Capítulo 02 (P02)',
      'S2A e S2B.',
    ].join('\n\n') + '\n',
  )
  await escrever('manuscrito/P01.md', 'FINAL-DE-P01: a porta se fechou.\n')
  const git = (...args: string[]) =>
    execFileSync('git', ['-c', 'user.name=teste', '-c', 'user.email=teste@localhost', ...args], { cwd: pasta, stdio: 'pipe' }).toString()
  git('init', '-q', '-b', 'main')
  git('add', '-A')
  git('commit', '-q', '-m', 'base')
  return { id, pasta, git }
}

const parecerBase = (verdict: 'pass' | 'revise' | 'blocked', findings: unknown[] = [], extra: object = {}) => ({
  chapterId: 'P02',
  verdict,
  findings,
  resolutions: [],
  sceneCoverage: [
    { id: 'S2A', covered: true },
    { id: 'S2B', covered: true },
  ],
  continuity: { summary: 'resumo P02', facts: [], openThreads: [] },
  ...extra,
})

const parecerVozBase = (verdict: 'pass' | 'revise' | 'blocked', findings: unknown[] = [], extra: object = {}) => ({
  chapterId: 'P02',
  verdict,
  findings,
  resolutions: [],
  ...extra,
})

const achado = (id: string, quote: string, extra: object = {}) => ({
  id,
  severity: 'required',
  basis: 'initial',
  evidence: { kind: 'candidate', quote },
  issue: `problema ${id}`,
  instruction: `corrija ${id}`,
  ...extra,
})

const revisao = (edicoes: Array<[string, string, string]>, blockers: string[] = []) => ({
  edicoes: edicoes.map(([findingId, antes, depois]) => ({ findingId, antes, depois })),
  blockers,
})

const TEXTO_REESCRITO = [
  'Remi chegou ao cais com a chave no bolso e conferiu cada engradado em voz baixa, sem pressa, antes de abrir o portão da doca nove.',
  'Lior largou a mochila no banco de madeira, acendeu a lanterna amarela e avisou que o turno da madrugada já tinha começado no píer.',
  'O guindaste girou uma vez sobre o concreto molhado, e os dois homens sabiam exatamente qual caixa precisava sair primeiro da plataforma.',
].join('\n\n')

beforeAll(async () => {
  await exigirAmbienteDeTesteLimpo()
  raiz = await pastaTemp('inngest-livro-f1')
  fakes = join(raiz, 'fakes')
  dados = join(raiz, 'dados')
  livros = join(raiz, 'livros')
  sqlite = join(raiz, 'inngest-sqlite')
  logs = join(raiz, 'logs')
  process.env.PLOT_DADOS_DIR = dados
  process.env.PLOT_LIVROS_DIR = livros
  if (pastaDeDados() !== dados) throw new Error(`isolamento quebrado: ${pastaDeDados()}`)
  await Promise.all([mkdir(fakes), mkdir(livros), mkdir(logs)])
  await instalarClisFalsas(fakes, {})
  execFileSync('npm', ['run', 'build'], { cwd: RAIZ, stdio: 'pipe' })
  await subirInngest()
  await subirApp()
}, 120_000)

afterAll(async () => {
  await parar(app)
  await parar(servidor)
  delete process.env.PLOT_DADOS_DIR
  delete process.env.PLOT_LIVROS_DIR
  if (raiz) await rm(raiz, { recursive: true, force: true })
}, 30_000)

beforeEach(async () => {
  await reiniciarFakes(fakes, {})
})

describe('Fase 1 (livro inteiro): modo autônomo, reauditoria integral e reescrita limpa', () => {
  it('autopromove capítulo aprovado em pass sem intervenção humana', async () => {
    const livro = await criarLivroNovo({ atos: [{ id: 'ato1', ultimoCapitulo: 'P02' }] })
    await reiniciarFakes(fakes, {
      'claude:escritor': [{ texto: TEXTO_P02 }],
      'claude:auditor factual': [{ json: parecerBase('pass') }],
      'claude:auditor de voz': [{ json: parecerVozBase('pass') }],
    })

    const inicio = await post('/plot/capitulos', { livro: livro.id, capitulo: 'P02', modo: 'autonomo' })
    expect(inicio.status).toBe(202)

    const final = await esperarRunEstado(inicio.corpo.runId, 'concluido')
    expect(final.resultado).toMatchObject({
      decisao: 'aceitar',
      promovidoAutomaticamente: true,
      arquivo: 'manuscrito/P02.md',
      revisaoPendente: ['ato1', 'livro'],
    })
    expect(await readFile(join(livro.pasta, 'manuscrito/P02.md'), 'utf-8')).toBe(`${TEXTO_P02}\n`)
    expect(JSON.parse(await readFile(join(livro.pasta, 'continuidade.json'), 'utf-8')).capitulos).toHaveLength(1)
    expect(livro.git('log', '-1', '--pretty=%s').trim()).toBe('Aceita o capítulo P02: Titulo P02')

    const chamadas = await lerChamadas(fakes)
    expect(contar(chamadas, 'escritor')).toBe(1)
    expect(contar(chamadas, 'auditor factual')).toBe(1)
    expect(contar(chamadas, 'auditor de voz')).toBe(1)
    expect(contar(chamadas, 'revisor')).toBe(0)
  })

  it('reaudita após a 2ª rodada de revisão no modo autônomo, envia instrução de releitura integral e autopromove em pass', async () => {
    const livro = await criarLivroNovo()
    await reiniciarFakes(fakes, {
      'claude:escritor': [{ texto: TEXTO_P02 }],
      'claude:auditor factual': [
        { json: parecerBase('revise', [achado('F-01', 'abriu a janela de carga')]) },
        // Reauditoria 1: resolve F-01, mas a revisão quebrou algo na linha alterada (F-02, regression). Desde 07/12/2026, o
        // critical_existing fora das linhas alteradas vira optional (reauditoria confere); só a regression reabre o ciclo.
        {
          json: parecerBase(
            'revise',
            [
              achado('F-02', 'abriu a porta da doca', {
                basis: 'regression',
                comparison: [{ quote: 'abriu a janela de carga' }],
                reason: 'a troca da revisão contradiz a continuidade do cais',
              }),
            ],
            {
              resolutions: [{ findingId: 'F-01', status: 'resolved' }],
              changedSpanChecks: [{ spanId: 'T001', status: 'finding', findingId: 'F-01' }],
            },
          ),
        },
        // Reauditoria 2 (obrigatória no modo autônomo após a 2ª revisão): aprova limpo!
        {
          json: parecerBase('pass', [], {
            resolutions: [{ findingId: 'F-02', status: 'resolved' }],
            changedSpanChecks: [{ spanId: 'T001', status: 'ok' }],
          }),
        },
      ],
      'claude:auditor de voz': [
        { json: parecerVozBase('pass') },
        { json: parecerVozBase('pass', [], { changedSpanChecks: [{ spanId: 'T001', status: 'ok' }] }) },
        { json: parecerVozBase('pass', [], { changedSpanChecks: [{ spanId: 'T001', status: 'ok' }] }) },
      ],
      'claude:revisor': [
        { json: revisao([['F-01', 'abriu a janela de carga', 'abriu a porta da doca']]) },
        { json: revisao([['F-02', 'olhava o relógio da torre', 'olhava o relógio de pulso']]) },
      ],
    })

    const inicio = await post('/plot/capitulos', { livro: livro.id, capitulo: 'P02', modo: 'autonomo' })
    const final = await esperarRunEstado(inicio.corpo.runId, 'concluido')
    expect(final.resultado).toMatchObject({ decisao: 'aceitar', promovidoAutomaticamente: true })
    const manuscrito = await readFile(join(livro.pasta, 'manuscrito/P02.md'), 'utf-8')
    expect(manuscrito).toContain('abriu a porta da doca')
    expect(manuscrito).toContain('olhava o relógio de pulso')

    const chamadas = await lerChamadas(fakes)
    expect(contar(chamadas, 'escritor')).toBe(1)
    expect(contar(chamadas, 'revisor')).toBe(2)
    expect(contar(chamadas, 'auditor factual')).toBe(3)
    expect(contar(chamadas, 'auditor de voz')).toBe(3)
    const reauditoria1 = chamadas.filter((c) => c.papel === 'auditor factual')[1]!
    expect(reauditoria1.usuario).toContain('Confronte o candidato inteiro')
    expect(reauditoria1.usuario).toContain('olhava o relógio da torre')
  })

  // Achado 9 (e 1) da auditoria contra o Bun (06/12/2026): todo mock usava facts [], e a reauditoria do P01 real zerou os
  // fatos (rodada-02, 7 → 0) sem o motor perceber. Aqui a 1ª auditoria registra um fato, a reauditoria devolve zero, o
  // motor recusa e o auditor refaz com o fato; o continuidade.json do capítulo aceito fica com ele.
  it('reauditoria que zera os fatos é recusada e refeita; a continuidade aceita preserva o fato', async () => {
    const livro = await criarLivroNovo()
    const fato = { id: 'F-CAIS', statement: 'Remi conta os volumes duas vezes', status: 'active', quote: 'contou os volumes duas vezes' }
    const continuidade = (facts: unknown[]) => ({ continuity: { summary: 'resumo P02', facts, openThreads: [] } })
    const reauditoria = (facts: unknown[]) =>
      parecerBase('pass', [], {
        ...continuidade(facts),
        resolutions: [{ findingId: 'F-01', status: 'resolved' }],
        changedSpanChecks: [{ spanId: 'T001', status: 'finding', findingId: 'F-01' }],
      })
    await reiniciarFakes(fakes, {
      'claude:escritor': [{ texto: TEXTO_P02 }],
      'claude:auditor factual': [
        { json: parecerBase('revise', [achado('F-01', 'abriu a janela de carga')], continuidade([fato])) },
        { json: reauditoria([]) },
        { json: reauditoria([fato]) },
      ],
      'claude:auditor de voz': [
        { json: parecerVozBase('pass') },
        { json: parecerVozBase('pass', [], { changedSpanChecks: [{ spanId: 'T001', status: 'ok' }] }) },
      ],
      'claude:revisor': [{ json: revisao([['F-01', 'abriu a janela de carga', 'abriu a porta da doca']]) }],
    })
    const inicio = await post('/plot/capitulos', { livro: livro.id, capitulo: 'P02', modo: 'autonomo' })
    const final = await esperarRunEstado(inicio.corpo.runId, 'concluido')
    expect(final.resultado).toMatchObject({ decisao: 'aceitar', promovidoAutomaticamente: true })
    const chamadas = await lerChamadas(fakes)
    expect(contar(chamadas, 'auditor factual')).toBe(3)
    expect(contar(chamadas, 'auditor de voz')).toBe(2)
    expect(chamadas.filter((c) => c.papel === 'auditor factual')[2]!.usuario).toMatch(/zerou os fatos/)
    const aceito = JSON.parse(await readFile(join(livro.pasta, 'continuidade.json'), 'utf-8')).capitulos.find((c: { chapterId: string }) => c.chapterId === 'P02')
    expect(aceito.continuity.facts.map((f: { id: string }) => f.id)).toEqual(['F-CAIS'])
  })

  it('tenta 1 reescrita limpa com diagnóstico após esgotar 2 rodadas sem passar e autopromove quando a reescrita passa', async () => {
    const livro = await criarLivroNovo()
    await reiniciarFakes(fakes, {
      'claude:escritor': [{ texto: TEXTO_P02 }, { texto: TEXTO_REESCRITO }],
      'claude:auditor factual': [
        // Tentativa 1: falha nas 2 rodadas de revisão
        { json: parecerBase('revise', [achado('F-01', 'abriu a janela de carga')]) },
        {
          json: parecerBase('revise', [achado('F-01', 'abriu a escotilha de carga', { basis: 'unresolved' })], {
            resolutions: [{ findingId: 'F-01', status: 'unresolved' }],
            changedSpanChecks: [{ spanId: 'T001', status: 'finding', findingId: 'F-01' }],
          }),
        },
        {
          json: parecerBase('revise', [achado('F-01', 'abriu a comporta de carga', { basis: 'unresolved' })], {
            resolutions: [{ findingId: 'F-01', status: 'unresolved' }],
            changedSpanChecks: [{ spanId: 'T001', status: 'finding', findingId: 'F-01' }],
          }),
        },
        // Tentativa 2 (reescrita limpa): aprova limpo!
        { json: parecerBase('pass') },
      ],
      'claude:auditor de voz': [
        { json: parecerVozBase('pass') },
        { json: parecerVozBase('pass', [], { changedSpanChecks: [{ spanId: 'T001', status: 'ok' }] }) },
        { json: parecerVozBase('pass', [], { changedSpanChecks: [{ spanId: 'T001', status: 'ok' }] }) },
        { json: parecerVozBase('pass') },
      ],
      'claude:revisor': [
        { json: revisao([['F-01', 'abriu a janela de carga', 'abriu a escotilha de carga']]) },
        { json: revisao([['F-01', 'abriu a escotilha de carga', 'abriu a comporta de carga']]) },
      ],
    })

    const inicio = await post('/plot/capitulos', { livro: livro.id, capitulo: 'P02', modo: 'autonomo' })
    const final = await esperarRunEstado(inicio.corpo.runId, 'concluido')
    expect(final.resultado).toMatchObject({
      decisao: 'aceitar',
      promovidoAutomaticamente: true,
      reescritas: 1,
      arquivo: 'manuscrito/P02.md',
    })
    expect(await readFile(join(livro.pasta, 'manuscrito/P02.md'), 'utf-8')).toBe(`${TEXTO_REESCRITO}\n`)
    expect(await readFile(join(livro.pasta, 'rascunhos/P02/reescrita-01.md'), 'utf-8')).toBe(TEXTO_REESCRITO)

    const chamadas = await lerChamadas(fakes)
    expect(contar(chamadas, 'escritor')).toBe(2)
    expect(contar(chamadas, 'revisor')).toBe(2)
    expect(contar(chamadas, 'auditor factual')).toBe(4)
    expect(contar(chamadas, 'auditor de voz')).toBe(4)
    const chamadaReescrita = chamadas.filter((c) => c.papel === 'escritor')[1]!
    expect(chamadaReescrita.usuario).toContain('Diagnóstico da tentativa anterior (reescrita limpa)')
    expect(chamadaReescrita.usuario).toContain('F-01')
  })

  it('falha sem entrar em esperando_autor em blocked (sem reescrever) e após esgotar as reescritas limpas', async () => {
    // Subcaso A: blocked na primeira auditoria falha direto sem reescrever e sem promover.
    const livroBlocked = await criarLivroNovo()
    await reiniciarFakes(fakes, {
      'claude:escritor': [{ texto: TEXTO_P02 }],
      'claude:auditor factual': [
        {
          json: parecerBase('blocked', [
            achado('F-B1', 'abriu a janela de carga', {
              evidence: { kind: 'authority_conflict', sources: ['CANON.md', 'MAPA.md'] },
            }),
          ]),
        },
      ],
      'claude:auditor de voz': [{ json: parecerVozBase('pass') }],
    })

    const runBlocked = await post('/plot/capitulos', { livro: livroBlocked.id, capitulo: 'P02', modo: 'autonomo' })
    const estadoBlocked = await esperarRunEstado(runBlocked.corpo.runId, 'falhou')
    expect(String(estadoBlocked.erro ?? '')).toContain('veredito=blocked')
    await expect(access(join(livroBlocked.pasta, 'manuscrito/P02.md'))).rejects.toThrow()
    const chamadasA = await lerChamadas(fakes)
    expect(contar(chamadasA, 'escritor')).toBe(1)
    expect(contar(chamadasA, 'auditor factual')).toBe(1)
    expect(contar(chamadasA, 'auditor de voz')).toBe(1)
    expect(contar(chamadasA, 'revisor')).toBe(0)

    // Subcaso B: falha na 1ª tentativa (sem edição), reescreve até 2 vezes (TETO_REESCRITAS = 2), falha de novo -> estado falhou.
    const livroFalha = await criarLivroNovo()
    await reiniciarFakes(fakes, {
      'claude:escritor': [{ texto: TEXTO_P02 }, { texto: TEXTO_REESCRITO }, { texto: TEXTO_REESCRITO }],
      'claude:auditor factual': [
        { json: parecerBase('revise', [achado('F-01', 'abriu a janela de carga')]) },
        { json: parecerBase('revise', [achado('F-02', 'chegou ao cais com a chave no bolso')]) },
        { json: parecerBase('revise', [achado('F-03', 'chegou ao cais com a chave no bolso')]) },
      ],
      'claude:auditor de voz': [
        { json: parecerVozBase('pass') },
        { json: parecerVozBase('pass') },
        { json: parecerVozBase('pass') },
      ],
      'claude:revisor': [
        { json: revisao([], ['F-01: exigiria reescrever o capítulo inteiro']) },
        { json: revisao([], ['F-02: ainda impossível localmente']) },
        { json: revisao([], ['F-03: sem conserto automático possível']) },
      ],
    })

    const runFalha = await post('/plot/capitulos', { livro: livroFalha.id, capitulo: 'P02', modo: 'autonomo' })
    const estadoFalha = await esperarRunEstado(runFalha.corpo.runId, 'falhou')
    expect(String(estadoFalha.erro ?? '')).toContain('após 2 reescrita(s)')
    await expect(access(join(livroFalha.pasta, 'manuscrito/P02.md'))).rejects.toThrow()

    const chamadasB = await lerChamadas(fakes)
    expect(contar(chamadasB, 'escritor')).toBe(3)
    expect(contar(chamadasB, 'auditor factual')).toBe(3)
    expect(contar(chamadasB, 'auditor de voz')).toBe(3)
    expect(contar(chamadasB, 'revisor')).toBe(3)
  }, 60_000)

  it('estende o ciclo cirúrgico com revisor-forte (opus-high) e histórico quando só resta regressão pontual, evitando reescrita', async () => {
    const livro = await criarLivroNovo()
    await reiniciarFakes(fakes, {
      'claude:escritor': [{ texto: TEXTO_P02 }],
      'claude:auditor factual': [
        { json: parecerBase('revise', [achado('F-01', 'abriu a janela de carga')]) },
        {
          json: parecerBase(
            'revise',
            [
              achado('F-N1', 'abriu a escotilha de carga', {
                basis: 'regression',
                comparison: [{ quote: 'abriu a janela de carga' }],
                reason: 'trocou janela por escotilha criando eco',
              }),
            ],
            {
              resolutions: [{ findingId: 'F-01', status: 'resolved' }],
              changedSpanChecks: [{ spanId: 'T001', status: 'finding', findingId: 'F-N1' }],
            },
          ),
        },
        // Ao fim da rodada 2 (noCiclo === TETO_RODADAS), ainda há 1 regressão pontual F-N2 -> modo autônomo faz rodada cirúrgica sem reescrever.
        {
          json: parecerBase(
            'revise',
            [
              achado('F-N2', 'olhou a água no fundo', {
                basis: 'regression',
                comparison: [{ quote: 'abriu a escotilha de carga' }],
                reason: 'repetiu frase do parágrafo vizinho',
              }),
            ],
            {
              resolutions: [{ findingId: 'F-N1', status: 'resolved' }],
              changedSpanChecks: [{ spanId: 'T001', status: 'finding', findingId: 'F-N2' }],
            },
          ),
        },
        {
          json: parecerBase('pass', [], {
            resolutions: [{ findingId: 'F-N2', status: 'resolved' }],
            changedSpanChecks: [{ spanId: 'T001', status: 'finding', findingId: 'F-N2' }],
          }),
        },
      ],
      'claude:auditor de voz': [
        { json: parecerVozBase('pass') },
        { json: parecerVozBase('pass', [], { changedSpanChecks: [{ spanId: 'T001', status: 'ok' }] }) },
        { json: parecerVozBase('pass', [], { changedSpanChecks: [{ spanId: 'T001', status: 'ok' }] }) },
        { json: parecerVozBase('pass', [], { changedSpanChecks: [{ spanId: 'T001', status: 'ok' }] }) },
      ],
      'claude:revisor': [
        { json: revisao([['F-01', 'abriu a janela de carga', 'abriu a escotilha de carga']]) },
        { json: revisao([['F-N1', 'abriu a escotilha de carga', 'olhou a água no fundo']]) },
        { json: revisao([['F-N2', 'olhou a água no fundo', 'abriu a comporta lateral']]) },
      ],
    })

    const run = await post('/plot/capitulos', { livro: livro.id, capitulo: 'P02', modo: 'autonomo' })
    const final = await esperarRunEstado(run.corpo.runId, 'concluido')
    expect(final.resultado).toMatchObject({ decisao: 'aceitar', promovidoAutomaticamente: true, arquivo: 'manuscrito/P02.md' })
    expect(final.resultado.reescritas).toBeUndefined()
    expect(await readFile(join(livro.pasta, 'manuscrito/P02.md'), 'utf-8')).toContain('abriu a comporta lateral')

    const chamadas = await lerChamadas(fakes)
    expect(contar(chamadas, 'escritor')).toBe(1)
    expect(contar(chamadas, 'auditor factual')).toBe(4)
    expect(contar(chamadas, 'auditor de voz')).toBe(4)
    const revCalls = chamadas.filter((c) => c.papel === 'revisor')
    expect(revCalls).toHaveLength(3)
    // Regressões (2ª e 3ª chamadas) usam revisor-forte (--effort high), e a 2ª/3ª trazem o histórico do ciclo.
    expect(revCalls[1]!.args).toContain('high')
    expect(revCalls[2]!.args).toContain('high')
    expect(revCalls[2]!.usuario).toContain('# Histórico do ciclo de revisão')
    expect(revCalls[2]!.usuario).toContain('F-N1')
  }, 60_000)

  it('extensão no modo autônomo: abaixo do mínimo expande, ainda abaixo espera o autor, máximo tolera +40% com aviso e acima reescreve', async () => {
    const TEXTO_CURTO = 'Remi abriu a porta do cais, falou com Lior sobre a carga e saiu na chuva sem dizer mais nada.'
    const fazerTexto = (n: number) => Array.from({ length: n }, (_, i) => `palavra${i + 1}`).join(' ') + '.'
    const TEXTO_32 = fazerTexto(32)
    const TEXTO_58 = fazerTexto(58)
    const TEXTO_75 = fazerTexto(75)

    // Subcaso A0: abaixo do mínimo nominal 40 (32 palavras) -> expande uma vez; segue curto -> não autopromove,
    // espera o autor com o tamanho à vista (mínimo firme, decisão do autor de 09/12/2026).
    const livroA0 = await criarLivroNovo()
    await reiniciarFakes(fakes, {
      'claude:escritor': [{ texto: TEXTO_32 }, { texto: TEXTO_32 }, { texto: TEXTO_32 }],
      'claude:auditor factual': [{ json: parecerBase('pass') }, { json: parecerBase('pass') }, { json: parecerBase('pass') }],
      'claude:auditor de voz': [{ json: parecerVozBase('pass') }, { json: parecerVozBase('pass') }, { json: parecerVozBase('pass') }],
    })
    const runA0 = await post('/plot/capitulos', { livro: livroA0.id, capitulo: 'P02', modo: 'autonomo' })
    const esperaA0 = await esperarRunEstado(runA0.corpo.runId, 'esperando_autor')
    expect(esperaA0.espera.avisosDoPlano.some((a: string) => /extensão abaixo do mínimo \(32 palavras/.test(a))).toBe(true)
    await expect(access(join(livroA0.pasta, 'manuscrito/P02.md'))).rejects.toThrow()
    const chamadasA0 = await lerChamadas(fakes)
    expect(contar(chamadasA0, 'escritor')).toBe(3)
    expect(contar(chamadasA0, 'auditor factual')).toBe(3)
    expect(contar(chamadasA0, 'auditor de voz')).toBe(3)

    // Subcaso A: abaixo do mínimo nominal (40) passa no auditor, aciona expansão, reescrita dentro da faixa autopromove.
    const livroA = await criarLivroNovo()
    await reiniciarFakes(fakes, {
      'claude:escritor': [{ texto: TEXTO_CURTO }, { texto: TEXTO_REESCRITO }],
      'claude:auditor factual': [{ json: parecerBase('pass') }, { json: parecerBase('pass') }],
      'claude:auditor de voz': [{ json: parecerVozBase('pass') }, { json: parecerVozBase('pass') }],
    })

    const runA = await post('/plot/capitulos', { livro: livroA.id, capitulo: 'P02', modo: 'autonomo' })
    const finalA = await esperarRunEstado(runA.corpo.runId, 'concluido')
    expect(finalA.resultado).toMatchObject({
      decisao: 'aceitar',
      promovidoAutomaticamente: true,
      reescritas: 1,
      arquivo: 'manuscrito/P02.md',
    })
    expect(await readFile(join(livroA.pasta, 'manuscrito/P02.md'), 'utf-8')).toBe(`${TEXTO_REESCRITO}\n`)

    const chamadasA = await lerChamadas(fakes)
    expect(contar(chamadasA, 'escritor')).toBe(2)
    expect(contar(chamadasA, 'auditor factual')).toBe(2)
    expect(contar(chamadasA, 'auditor de voz')).toBe(2)
    expect(contar(chamadasA, 'revisor')).toBe(0)
    // Aprovado e curto: o escritor-agente recebe a pasta com rascunho.md para desenvolver, não a reescrita do zero.
    const promptExpansao = chamadasA.filter((c) => c.papel === 'escritor')[1]!.usuario
    expect(promptExpansao).toContain('/rascunho.md')
    expect(promptExpansao).toContain('Cenas do plano:')
    expect(promptExpansao).toContain('desenvolva em cena a que ficou em resumo')
    expect(promptExpansao).not.toContain('Reescreva o capítulo completo do zero')

    // Subcaso B: aprovado limpo e ainda abaixo do mínimo depois da única expansão -> espera o autor, sem promover
    // (mínimo firme). Caso real: P03 com 2557 palavras para mínimo 2600.
    const livroB = await criarLivroNovo()
    await reiniciarFakes(fakes, {
      'claude:escritor': [{ texto: TEXTO_CURTO }, { texto: TEXTO_CURTO }, { texto: TEXTO_CURTO }],
      'claude:auditor factual': [{ json: parecerBase('pass') }, { json: parecerBase('pass') }, { json: parecerBase('pass') }],
      'claude:auditor de voz': [{ json: parecerVozBase('pass') }, { json: parecerVozBase('pass') }, { json: parecerVozBase('pass') }],
    })

    const runB = await post('/plot/capitulos', { livro: livroB.id, capitulo: 'P02', modo: 'autonomo' })
    const esperaB = await esperarRunEstado(runB.corpo.runId, 'esperando_autor')
    expect(esperaB.espera.avisosDoPlano.some((a: string) => /abaixo do mínimo/.test(a))).toBe(true)
    await expect(access(join(livroB.pasta, 'manuscrito/P02.md'))).rejects.toThrow()

    const chamadasB = await lerChamadas(fakes)
    expect(contar(chamadasB, 'escritor')).toBe(3)
    expect(contar(chamadasB, 'auditor factual')).toBe(3)
    expect(contar(chamadasB, 'auditor de voz')).toBe(3)
    expect(contar(chamadasB, 'revisor')).toBe(0)

    // Subcaso C1: acima do máximo nominal (58 palavras para faixa 40..50, dentro do teto de +40% = 70) -> autopromove direto com aviso.
    const livroC1 = await criarLivroNovo({ wordRange: { min: 40, max: 50 } })
    await reiniciarFakes(fakes, {
      'claude:escritor': [{ texto: TEXTO_58 }],
      'claude:auditor factual': [{ json: parecerBase('pass') }],
      'claude:auditor de voz': [{ json: parecerVozBase('pass') }],
    })

    const runC1 = await post('/plot/capitulos', { livro: livroC1.id, capitulo: 'P02', modo: 'autonomo' })
    const finalC1 = await esperarRunEstado(runC1.corpo.runId, 'concluido')
    expect(finalC1.resultado).toMatchObject({
      decisao: 'aceitar',
      promovidoAutomaticamente: true,
      palavras: 58,
      arquivo: 'manuscrito/P02.md',
    })
    expect(finalC1.resultado.avisos.some((a: string) => /máximo \+40% \(70\)/.test(a))).toBe(true)
    const chamadasC1 = await lerChamadas(fakes)
    expect(contar(chamadasC1, 'escritor')).toBe(1)
    expect(contar(chamadasC1, 'auditor factual')).toBe(1)
    expect(contar(chamadasC1, 'auditor de voz')).toBe(1)
    expect(contar(chamadasC1, 'revisor')).toBe(0)

    // Subcaso C2: acima de +40% (75 palavras > 70) -> aciona reescrita limpa com diagnóstico e autopromove quando volta dentro do teto (58 palavras).
    const livroC2 = await criarLivroNovo({ wordRange: { min: 40, max: 50 } })
    await reiniciarFakes(fakes, {
      'claude:escritor': [{ texto: TEXTO_75 }, { texto: TEXTO_58 }],
      'claude:auditor factual': [{ json: parecerBase('pass') }, { json: parecerBase('pass') }],
      'claude:auditor de voz': [{ json: parecerVozBase('pass') }, { json: parecerVozBase('pass') }],
    })

    const runC2 = await post('/plot/capitulos', { livro: livroC2.id, capitulo: 'P02', modo: 'autonomo' })
    const finalC2 = await esperarRunEstado(runC2.corpo.runId, 'concluido')
    expect(finalC2.resultado).toMatchObject({
      decisao: 'aceitar',
      promovidoAutomaticamente: true,
      reescritas: 1,
      palavras: 58,
      arquivo: 'manuscrito/P02.md',
    })
    const chamadasC2 = await lerChamadas(fakes)
    expect(contar(chamadasC2, 'escritor')).toBe(2)
    expect(contar(chamadasC2, 'auditor factual')).toBe(2)
    expect(contar(chamadasC2, 'auditor de voz')).toBe(2)
    expect(contar(chamadasC2, 'revisor')).toBe(0)
    expect(chamadasC2.filter((c) => c.papel === 'escritor')[1]!.usuario).toContain('acima do teto de aceite (máximo +40%: 70 palavras para máximo nominal de 50)')
  })

  it('reescrita do zero aprovada mas curta ainda ganha uma expansão (caso do P02 do livro de ensaio) e autopromove', async () => {
    const TEXTO_CURTO = 'Remi abriu a porta do cais, falou com Lior sobre a carga e saiu na chuva sem dizer mais nada.'
    const livro = await criarLivroNovo()
    await reiniciarFakes(fakes, {
      'claude:escritor': [{ texto: TEXTO_P02 }, { texto: TEXTO_CURTO }, { texto: TEXTO_REESCRITO }],
      'claude:auditor factual': [
        { json: parecerBase('revise', [achado('F-01', 'abriu a janela de carga')]) },
        {
          json: parecerBase('revise', [achado('F-01', 'abriu a escotilha de carga', { basis: 'unresolved' })], {
            resolutions: [{ findingId: 'F-01', status: 'unresolved' }],
            changedSpanChecks: [{ spanId: 'T001', status: 'finding', findingId: 'F-01' }],
          }),
        },
        {
          json: parecerBase('revise', [achado('F-01', 'abriu a comporta de carga', { basis: 'unresolved' })], {
            resolutions: [{ findingId: 'F-01', status: 'unresolved' }],
            changedSpanChecks: [{ spanId: 'T001', status: 'finding', findingId: 'F-01' }],
          }),
        },
        // Reescrita do zero: aprovada, mas curta.
        { json: parecerBase('pass') },
        // Expansão: aprovada e dentro da faixa.
        { json: parecerBase('pass') },
      ],
      'claude:auditor de voz': [
        { json: parecerVozBase('pass') },
        { json: parecerVozBase('pass', [], { changedSpanChecks: [{ spanId: 'T001', status: 'ok' }] }) },
        { json: parecerVozBase('pass', [], { changedSpanChecks: [{ spanId: 'T001', status: 'ok' }] }) },
        { json: parecerVozBase('pass') },
        { json: parecerVozBase('pass') },
      ],
      'claude:revisor': [
        { json: revisao([['F-01', 'abriu a janela de carga', 'abriu a escotilha de carga']]) },
        { json: revisao([['F-01', 'abriu a escotilha de carga', 'abriu a comporta de carga']]) },
      ],
    })
    const run = await post('/plot/capitulos', { livro: livro.id, capitulo: 'P02', modo: 'autonomo' })
    const final = await esperarRunEstado(run.corpo.runId, 'concluido')
    expect(final.resultado).toMatchObject({ decisao: 'aceitar', promovidoAutomaticamente: true, reescritas: 2 })
    expect(await readFile(join(livro.pasta, 'manuscrito/P02.md'), 'utf-8')).toBe(`${TEXTO_REESCRITO}\n`)
    const escritor = (await lerChamadas(fakes)).filter((c) => c.papel === 'escritor')
    expect(escritor).toHaveLength(3)
    expect(escritor[1]!.usuario).toContain('Reescreva o capítulo completo do zero')
    expect(escritor[2]!.usuario).toContain('foi aprovado pelo auditor')
    expect(escritor[2]!.usuario).toContain('/rascunho.md')
    expect(escritor[2]!.usuario).toContain('abaixo do mínimo de 40')
  })

  it('Passo 3: o primeiro capítulo de um narrador novo para para o aceite do autor; com a flag desligada, autopromove', async () => {
    const roteiro = {
      'claude:escritor': [{ texto: TEXTO_P02 }],
      'claude:auditor factual': [{ json: parecerBase('pass') }],
      'claude:auditor de voz': [{ json: parecerVozBase('pass') }],
    }
    const trocarNarrador = async (livro: Awaited<ReturnType<typeof criarLivroNovo>>, extra: Record<string, unknown>) => {
      const arquivo = join(livro.pasta, 'livro.json')
      const json = JSON.parse(await readFile(arquivo, 'utf-8'))
      json.chapters[1].pov = 'Lior'
      Object.assign(json, extra)
      await writeFile(arquivo, JSON.stringify(json))
      livro.git('add', '-A')
      livro.git('commit', '-q', '-m', 'narrador novo')
    }

    // Ligada (padrão): P02 é do primeiro capítulo de Lior, o ciclo aprova e o capítulo espera o autor.
    const livro = await criarLivroNovo()
    await trocarNarrador(livro, {})
    await reiniciarFakes(fakes, roteiro)
    const run = await post('/plot/capitulos', { livro: livro.id, capitulo: 'P02', modo: 'autonomo' })
    const espera = await esperarRunEstado(run.corpo.runId, 'esperando_autor')
    expect(espera.espera.veredito).toBe('pass')
    expect(espera.espera.avisosDoPlano.some((a: string) => a.includes('Calibração') && a.includes('Lior'))).toBe(true)
    await expect(access(join(livro.pasta, 'manuscrito/P02.md'))).rejects.toThrow()
    // O aceite do autor é o mesmo do modo supervisionado e fecha o capítulo.
    const decisao = await post('/plot/decidir', { livro: livro.id, decisao: 'aceitar' })
    expect(decisao.status).toBe(202)
    const final = await esperarRunEstado(run.corpo.runId, 'concluido')
    expect(final.resultado).toMatchObject({ decisao: 'aceitar', arquivo: 'manuscrito/P02.md' })
    expect(await readFile(join(livro.pasta, 'manuscrito/P02.md'), 'utf-8')).toBe(`${TEXTO_P02}\n`)

    // Desligada: o mesmo livro autopromove sem parar.
    const livroLivre = await criarLivroNovo()
    await trocarNarrador(livroLivre, { calibracaoPorNarrador: false })
    await reiniciarFakes(fakes, roteiro)
    const runLivre = await post('/plot/capitulos', { livro: livroLivre.id, capitulo: 'P02', modo: 'autonomo' })
    const finalLivre = await esperarRunEstado(runLivre.corpo.runId, 'concluido')
    expect(finalLivre.resultado).toMatchObject({ decisao: 'aceitar', promovidoAutomaticamente: true })
  }, 60_000)

  it('Passo 3: achado de voz que sobra não reescreve do zero; o capítulo é aceito com a pendência de voz nos avisos', async () => {
    const livro = await criarLivroNovo()
    await reiniciarFakes(fakes, {
      'claude:escritor': [{ texto: TEXTO_P02 }],
      'claude:auditor factual': [{ json: parecerBase('pass') }],
      'claude:auditor de voz': [{ json: parecerVozBase('revise', [achado('V-01', 'abriu a janela de carga', { category: 'voice' })]) }],
      'claude:revisor': [{ json: revisao([], ['V-01: o trecho é a voz do narrador, sem conserto local']) }],
    })
    const run = await post('/plot/capitulos', { livro: livro.id, capitulo: 'P02', modo: 'autonomo' })
    const final = await esperarRunEstado(run.corpo.runId, 'concluido')
    expect(final.resultado).toMatchObject({ decisao: 'aceitar', promovidoAutomaticamente: true, arquivo: 'manuscrito/P02.md' })
    expect(final.resultado.reescritas).toBeUndefined()
    expect(final.resultado.avisos.some((a: string) => a.includes('pendência de voz V-01') && a.includes('problema V-01'))).toBe(true)
    const chamadas = await lerChamadas(fakes)
    expect(contar(chamadas, 'escritor')).toBe(1)
  })

  it('grava os achados opcionais que ficaram no texto aceito e os comita com o capítulo', async () => {
    const livro = await criarLivroNovo()
    const trechoQueFica = TEXTO_P02.split(' ').slice(0, 4).join(' ')
    const opcionalQueFica = { ...achado('F-P02-O1', trechoQueFica), severity: 'optional', issue: 'colchete esquecido' }
    await reiniciarFakes(fakes, {
      'claude:escritor': [{ texto: TEXTO_P02 }],
      'claude:auditor factual': [{ json: parecerBase('pass', [opcionalQueFica]) }],
      'claude:auditor de voz': [{ json: parecerVozBase('pass') }],
    })
    const run = await post('/plot/capitulos', { livro: livro.id, capitulo: 'P02', modo: 'autonomo' })
    const final = await esperarRunEstado(run.corpo.runId, 'concluido')
    expect(final.resultado).toMatchObject({ decisao: 'aceitar', opcionaisEmAberto: 1 })
    expect(final.resultado.avisos.some((a: string) => a.includes('pareceres/P02/opcionais-em-aberto.md'))).toBe(true)
    const arquivo = await readFile(join(livro.pasta, 'pareceres/P02/opcionais-em-aberto.md'), 'utf-8')
    expect(arquivo).toContain('F-P02-O1')
    expect(arquivo).toContain('colchete esquecido')
    expect(livro.git('show', '--name-only', '--pretty=', 'HEAD')).toContain('pareceres/P02/opcionais-em-aberto.md')
  })
})
