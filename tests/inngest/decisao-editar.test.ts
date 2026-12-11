import { fileURLToPath } from 'node:url'
import { execFileSync, spawn, type ChildProcess } from 'node:child_process'
import { mkdir, open, readFile, writeFile } from 'node:fs/promises'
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

async function http(metodo: string, rota: string, corpo?: unknown) {
  const r = await fetch(`${APP}${rota}`, {
    method: metodo,
    headers: metodo === 'GET' ? undefined : { 'content-type': 'application/json' },
    body: corpo === undefined ? undefined : JSON.stringify(corpo),
  })
  return { status: r.status, corpo: (await r.json()) as Record<string, any> }
}

const get = (rota: string) => http('GET', rota)
const post = (rota: string, corpo?: unknown) => http('POST', rota, corpo ?? {})

async function esperarRunEstado(runId: string, estado: string, timeoutMs = 90_000): Promise<Record<string, any>> {
  const inicio = Date.now()
  let ultimo: Record<string, any> | undefined
  while (Date.now() - inicio < timeoutMs) {
    const r = await get(`/plot/runs/${runId}`)
    if (r.status === 200) {
      ultimo = r.corpo
      if (ultimo.estado === estado) return ultimo
    }
    await dormir(200)
  }
  throw new Error(`run ${runId} não chegou a ${estado}: ${JSON.stringify(ultimo)}`)
}

async function criarLivroNovo() {
  seqLivro++
  const id = `livro-editar-${seqLivro}`
  const pasta = join(livros, id)
  const escrever = async (relativo: string, texto: string) => {
    await mkdir(dirname(join(pasta, relativo)), { recursive: true })
    await writeFile(join(pasta, relativo), texto)
  }
  const defs = [1, 2].map((n) => ({
    id: `P0${n}`,
    order: n,
    title: `Titulo P0${n}`,
    pov: 'Remi',
    wordRange: { min: 40, max: 400 },
    sceneIds: [`S${n}A`, `S${n}B`],
    plan: [
      { path: 'planejamento/CONCEPCAO.md' },
      { path: 'planejamento/MAPA.md', section: `### Capítulo 0${n} (P0${n})` },
    ],
    voiceRefs: [{ path: 'VOZ.md' }],
    outputPath: `manuscrito/P0${n}.md`,
  }))
  await escrever('livro.json', JSON.stringify({ language: 'en-US', chapters: defs }))
  await escrever('VOZ.md', '# Voice\n\nVOZ-DO-TESTE.\n')
  await escrever('CANON.md', '# Canon\n\n## Personagens\n\n| Personagem | Fatos |\n|---|---|\n| **Remi** | Piloto. |\n')
  await escrever('planejamento/CONCEPCAO.md', '# Concepção\n\nCONCEPCAO.\n')
  await escrever(
    'planejamento/MAPA.md',
    '# Mapa\n\n### Capítulo 01 (P01)\n\nS1A: base.\n\nS1B: base.\n\n### Capítulo 02 (P02)\n\nS2A: cais.\n\nS2B: embarque.\n',
  )
  await escrever('manuscrito/P01.md', 'FINAL-DE-P01: a porta se fechou.\n')
  const git = (...args: string[]) =>
    execFileSync('git', ['-c', 'user.name=teste', '-c', 'user.email=teste@localhost', ...args], { cwd: pasta, stdio: 'pipe' }).toString()
  git('init', '-q', '-b', 'main')
  git('add', '-A')
  git('commit', '-q', '-m', 'base')
  return { id, pasta, git }
}

const parecerPass = {
  chapterId: 'P02',
  verdict: 'pass',
  findings: [],
  resolutions: [],
  sceneCoverage: [{ id: 'S2A', covered: true }, { id: 'S2B', covered: true }],
  continuity: { summary: 'ok', facts: [], openThreads: [] },
}

beforeAll(async () => {
  await exigirAmbienteDeTesteLimpo()
  raiz = await pastaTemp('inngest-decisao-editar')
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

  servidor = spawn(
    CLI,
    ['start', '--host', '127.0.0.1', '--port', '8288', '--sqlite-dir', sqlite, '--signing-key', CHAVE, '--event-key', 'prova-local'],
    { cwd: RAIZ, stdio: ['ignore', 'pipe', 'pipe'] },
  )
  const logInngest = await open(join(logs, 'inngest.log'), 'a')
  servidor.stdout?.on('data', (b: Buffer) => { void logInngest.appendFile(b).catch(() => {}) })
  servidor.stderr?.on('data', (b: Buffer) => { void logInngest.appendFile(b).catch(() => {}) })
  servidor.once('exit', () => { void logInngest.close().catch(() => {}) })
  await esperarHttp('http://127.0.0.1:8288/health')

  const build = spawn(process.execPath, ['scripts/build-inngest.mjs'], { cwd: RAIZ, stdio: 'inherit' })
  const code = await new Promise<number | null>((resolve) => build.once('exit', resolve))
  if (code !== 0) throw new Error(`build falhou: ${code}`)

  app = spawn(process.execPath, ['dist/main.js'], {
    cwd: RAIZ,
    env: {
      PATH: join(fakes, 'bin') + ':/usr/bin:/bin',
      HOME: process.env.HOME ?? '',
      PLOT_DADOS_DIR: dados,
      PLOT_LIVROS_DIR: livros,
      INNGEST_DEV: '1',
      INNGEST_BASE_URL: 'http://127.0.0.1:8288',
      INNGEST_EVENT_KEY: 'prova-local',
      INNGEST_SIGNING_KEY: CHAVE,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  const logApp = await open(join(logs, 'app.log'), 'a')
  app.stdout?.on('data', (b: Buffer) => { void logApp.appendFile(b).catch(() => {}) })
  app.stderr?.on('data', (b: Buffer) => { void logApp.appendFile(b).catch(() => {}) })
  app.once('exit', () => { void logApp.close().catch(() => {}) })
  await esperarHttp(`${APP}/plot/saude`)
  await esperarConexaoInngest(APP)
}, 90_000)

afterAll(async () => {
  await parar(app)
  await parar(servidor)
  delete process.env.PLOT_DADOS_DIR
  delete process.env.PLOT_LIVROS_DIR
}, 30_000)

beforeEach(async () => {
  await reiniciarFakes(fakes, {})
})

describe('decisão editar (cópia do autor)', () => {
  it('recusa cópia inválida com 400 sem perder esperando_autor e promove cópia válida até o commit', async () => {
    const livro = await criarLivroNovo()
    const editado = TEXTO_P02.replace('janela de carga', 'porta metálica do cais')
    await reiniciarFakes(fakes, {
      'claude:escritor': [{ texto: TEXTO_P02 }],
      'claude:auditor factual': [{ json: parecerPass }],
      'claude:auditor de voz': [{ json: { chapterId: 'P02', verdict: 'pass', findings: [], resolutions: [] } }],
      'claude:registrador': [
        {
          json: {
            summary: 'Remi abriu a porta metálica do cais.',
            facts: [
              {
                id: 'F-porta-cais',
                statement: 'A porta metálica do cais estava destrancada.',
                status: 'active',
                quote: 'Remi abriu a porta metálica do cais',
                foraDoCanon: true,
              },
            ],
            openThreads: [],
          },
        },
      ],
    })

    const ini = await post('/plot/capitulos', { livro: livro.id, capitulo: 'P02' })
    expect(ini.status).toBe(202)
    await esperarRunEstado(ini.corpo.runId, 'esperando_autor')

    expect((await post('/plot/decidir', { livro: livro.id, decisao: 'editar' })).status).toBe(400)
    expect((await post('/plot/decidir', { livro: livro.id, decisao: 'editar', arquivo: 'manuscrito/P01.md' })).status).toBe(400)

    await mkdir(join(livro.pasta, 'edicoes'), { recursive: true })
    await writeFile(join(livro.pasta, 'edicoes/P02-ruim.md'), `${editado}\n\nLinha ruim; aqui.`)
    expect((await post('/plot/decidir', { livro: livro.id, decisao: 'editar', arquivo: 'edicoes/P02-ruim.md' })).status).toBe(400)
    expect((await get(`/plot/runs/${ini.corpo.runId}`)).corpo.estado).toBe('esperando_autor')

    await writeFile(join(livro.pasta, 'edicoes/P02-autoral.md'), editado)
    const dec = await post('/plot/decidir', { livro: livro.id, decisao: 'editar', arquivo: 'edicoes/P02-autoral.md' })
    expect(dec.status).toBe(202)

    const fim = await esperarRunEstado(ini.corpo.runId, 'concluido')
    expect(fim.resultado).toMatchObject({ decisao: 'editar', arquivo: 'manuscrito/P02.md' })
    expect(await readFile(join(livro.pasta, 'manuscrito/P02.md'), 'utf-8')).toBe(`${editado}\n`)
    expect(await readFile(join(livro.pasta, 'fatos-novos.md'), 'utf-8')).toContain('F-porta-cais')
    expect(livro.git('log', '-1', '--pretty=%s')).toContain('Aceita o capítulo P02')

    const chamadas = await lerChamadas(fakes)
    expect(contar(chamadas, 'escritor')).toBe(1)
    expect(contar(chamadas, 'auditor factual')).toBe(1)
    expect(contar(chamadas, 'auditor de voz')).toBe(1)
    expect(contar(chamadas, 'registrador')).toBe(1)
  }, 120_000)
})
