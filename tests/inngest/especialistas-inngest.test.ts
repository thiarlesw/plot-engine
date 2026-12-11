// Testes de integração dos auditores especialistas (Factual no agy + fallback Sonnet,
// Voz/Anti-IA no Opus-high em dossiê enxuto, reauditoria seletiva e mínimo firme na extensão).
// Nenhuma chamada real a claude/agy: somente CLIs falsas com contagem exata por papel.
import { fileURLToPath } from 'node:url'
import { execFileSync, spawn, type ChildProcess } from 'node:child_process'
import { mkdir, open, readFile, rm, writeFile } from 'node:fs/promises'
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

async function criarLivroNovo(opcoes: { wordRange?: { min: number; max: number } } = {}) {
  seqLivro++
  const id = `livro-esp-${seqLivro}`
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
  await escrever('livro.json', JSON.stringify({ language: 'pt-BR', chapters: caps }))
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
  await escrever(
    'continuidade.json',
    JSON.stringify({
      versao: 1,
      capitulos: [
        {
          chapterId: 'P01',
          order: 1,
          continuity: {
            summary: 'CONTINUIDADE-DO-TESTE: P01 no cais.',
            facts: [],
            openThreads: [],
          },
        },
      ],
    }),
  )
  const git = (...args: string[]) =>
    execFileSync('git', ['-c', 'user.name=teste', '-c', 'user.email=teste@localhost', ...args], { cwd: pasta, stdio: 'pipe' }).toString()
  git('init', '-q', '-b', 'main')
  git('add', '-A')
  git('commit', '-q', '-m', 'base')
  return { id, pasta, git }
}

const parecerFactualBase = (verdict: 'pass' | 'revise' | 'blocked', findings: unknown[] = [], extra: object = {}) => ({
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

const revisao = (edicoes: Array<[string, string, string]>) => ({
  edicoes: edicoes.map(([findingId, antes, depois]) => ({ findingId, antes, depois })),
  blockers: [],
})

beforeAll(async () => {
  await exigirAmbienteDeTesteLimpo()
  raiz = await pastaTemp('inngest-especialistas')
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
  await post('/plot/limpar-indisponibilidade', { cli: 'agy' })
  await post('/plot/limpar-indisponibilidade', { cli: 'claude' })
})

describe('Auditores especialistas e tolerância de extensão no Inngest', () => {
  it('funde achados F- e V-, isola contextos (Voz sem CANON/continuidade) e manda ambos ao revisor', async () => {
    const livro = await criarLivroNovo()
    await reiniciarFakes(fakes, {
      'claude:escritor': [{ texto: TEXTO_P02 }],
      'claude:auditor factual': [
        { json: parecerFactualBase('revise', [achado('F-01', 'abriu a janela de carga')]) },
        {
          json: parecerFactualBase('pass', [], {
            resolutions: [{ findingId: 'F-01', status: 'resolved' }],
            changedSpanChecks: [
              { spanId: 'T001', status: 'finding', findingId: 'F-01' },
              { spanId: 'T002', status: 'ok' },
            ],
          }),
        },
      ],
      'claude:auditor de voz': [
        { json: parecerVozBase('revise', [achado('V-01', 'olhava o relógio da torre')]) },
        {
          json: parecerVozBase('pass', [], {
            resolutions: [{ findingId: 'V-01', status: 'resolved' }],
            changedSpanChecks: [
              { spanId: 'T001', status: 'ok' },
              { spanId: 'T002', status: 'finding', findingId: 'V-01' },
            ],
          }),
        },
      ],
      'claude:revisor': [
        {
          json: revisao([
            ['F-01', 'abriu a janela de carga', 'abriu a porta da doca'],
            ['V-01', 'olhava o relógio da torre', 'conferia a hora no pulso'],
          ]),
        },
      ],
    })

    const ini = await post('/plot/capitulos', { livro: livro.id, capitulo: 'P02', modo: 'autonomo' })
    const fim = await esperarRunEstado(ini.corpo.runId, 'concluido')
    expect(fim.resultado).toMatchObject({ decisao: 'aceitar', promovidoAutomaticamente: true, arquivo: 'manuscrito/P02.md' })

    const chamadas = await lerChamadas(fakes)
    expect(contar(chamadas, 'auditor factual')).toBe(2)
    expect(contar(chamadas, 'auditor de voz')).toBe(2)
    expect(contar(chamadas, 'revisor')).toBe(1)

    const factual0 = chamadas.find((c) => c.papel === 'auditor factual')!
    const voz0 = chamadas.find((c) => c.papel === 'auditor de voz')!
    const revisor0 = chamadas.find((c) => c.papel === 'revisor')!

    expect(factual0.usuario).toContain('CANON-DO-TESTE')
    expect(factual0.usuario).toContain('CONTINUIDADE-DO-TESTE')
    expect(voz0.usuario).toContain('VOZ-DO-TESTE')
    expect(voz0.usuario).not.toContain('CANON-DO-TESTE')
    expect(voz0.usuario).not.toContain('CONTINUIDADE-DO-TESTE')
    expect(revisor0.usuario).toContain('F-01')
    expect(revisor0.usuario).toContain('V-01')
  }, 60_000)

  it('reauditoria seletiva: quando só há achado de voz (V-01), o auditor factual não é rechamado', async () => {
    const livro = await criarLivroNovo()
    await reiniciarFakes(fakes, {
      'claude:escritor': [{ texto: TEXTO_P02 }],
      'claude:auditor factual': [{ json: parecerFactualBase('pass') }],
      'claude:auditor de voz': [
        { json: parecerVozBase('revise', [achado('V-01', 'olhava o relógio da torre')]) },
        {
          json: parecerVozBase('pass', [], {
            resolutions: [{ findingId: 'V-01', status: 'resolved' }],
            changedSpanChecks: [{ spanId: 'T001', status: 'finding', findingId: 'V-01' }],
          }),
        },
      ],
      'claude:revisor': [
        { json: revisao([['V-01', 'olhava o relógio da torre', 'conferia a hora no pulso']]) },
      ],
    })

    const ini = await post('/plot/capitulos', { livro: livro.id, capitulo: 'P02', modo: 'autonomo' })
    const fim = await esperarRunEstado(ini.corpo.runId, 'concluido')
    expect(fim.resultado).toMatchObject({ decisao: 'aceitar', promovidoAutomaticamente: true, arquivo: 'manuscrito/P02.md' })

    const chamadas = await lerChamadas(fakes)
    expect(contar(chamadas, 'auditor factual')).toBe(1)
    expect(contar(chamadas, 'auditor de voz')).toBe(2)
    expect(contar(chamadas, 'revisor')).toBe(1)
  }, 60_000)

  it('auditor factual roda em claude/sonnet-medium e auditor de voz em claude/opus-medium sem chamar agy', async () => {
    const livro = await criarLivroNovo()
    await reiniciarFakes(fakes, {
      'claude:escritor': [{ texto: TEXTO_P02 }],
      'claude:auditor factual': [{ json: parecerFactualBase('pass') }],
      'claude:auditor de voz': [{ json: parecerVozBase('pass') }],
    })

    const ini = await post('/plot/capitulos', { livro: livro.id, capitulo: 'P02', modo: 'autonomo' })
    const fim = await esperarRunEstado(ini.corpo.runId, 'concluido')
    expect(fim.resultado).toMatchObject({ decisao: 'aceitar', promovidoAutomaticamente: true, arquivo: 'manuscrito/P02.md' })

    const chamadas = await lerChamadas(fakes)
    expect(chamadas.some((c) => c.cli === 'agy')).toBe(false)
    const chamadaFactual = chamadas.find((c) => c.cli === 'claude' && c.papel === 'auditor factual')
    const chamadaVoz = chamadas.find((c) => c.cli === 'claude' && c.papel === 'auditor de voz')
    expect(chamadaFactual?.args).toContain('sonnet')
    expect(chamadaFactual?.args).toContain('medium')
    expect(chamadaVoz?.args).toContain('opus')
    expect(chamadaVoz?.args).toContain('medium')
  }, 60_000)

  it('mínimo firme: 31 palavras para min 40 expande duas vezes e, ainda curto, espera o autor sem promover', async () => {
    const livro = await criarLivroNovo({ wordRange: { min: 40, max: 400 } })
    const texto31 = Array.from({ length: 31 }, (_, i) => `termo${i + 1}`).join(' ') + '.'
    await reiniciarFakes(fakes, {
      'claude:escritor': [{ texto: texto31 }, { texto: texto31 }, { texto: texto31 }],
      'claude:auditor factual': [{ json: parecerFactualBase('pass') }, { json: parecerFactualBase('pass') }, { json: parecerFactualBase('pass') }],
      'claude:auditor de voz': [{ json: parecerVozBase('pass') }, { json: parecerVozBase('pass') }, { json: parecerVozBase('pass') }],
    })

    const ini = await post('/plot/capitulos', { livro: livro.id, capitulo: 'P02', modo: 'autonomo' })
    const fim = await esperarRunEstado(ini.corpo.runId, 'esperando_autor')
    expect(fim.espera.avisosDoPlano.some((a: string) => /extensão abaixo do mínimo \(31 palavras/.test(a))).toBe(true)

    const chamadas = await lerChamadas(fakes)
    expect(contar(chamadas, 'escritor')).toBe(3)
    expect(contar(chamadas, 'auditor factual')).toBe(3)
    expect(contar(chamadas, 'auditor de voz')).toBe(3)
  }, 60_000)
})
