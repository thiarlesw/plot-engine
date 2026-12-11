// Testes de resiliência nas funções reais do motor (reinício com SIGTERM/SIGKILL, retomada após SIGKILL
// no meio de step pago, chamada longa acima de 5 min e orçamento de steps com continuação em run nova).
import { fileURLToPath } from 'node:url'
import { execFileSync, spawn, type ChildProcess } from 'node:child_process'
import { mkdir, open, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { setTimeout as dormir } from 'node:timers/promises'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { clienteDoBanco } from '../../src/banco'
import { pastaDeDados } from '../../src/config'
import { enviarEvento, listarRuns, obterRun } from './api-local'
import { exigirAmbienteDeTesteLimpo } from './guarda-integracao'
import { instalarClisFalsas } from '../helpers/fake'
import { TEXTO_P02 } from '../helpers/livro'
import { pastaTemp } from '../helpers/tmp'
import { contar, esperarConexaoInngest, lerChamadas, reiniciarFakes } from './helpers'

const RAIZ = fileURLToPath(new URL('../../', import.meta.url))
const CLI = join(RAIZ, 'node_modules/.bin/inngest-cli')
const CHAVE = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef'
const APP = 'http://127.0.0.1:4112'
const PRAZO_RUN_ORFA_MS = 30_000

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
    // Prazo curto para a run perdida pelo reinício do servidor Inngest (runs.ts, reconciliarRunOrfa).
    PLOT_PRAZO_RUN_ORFA_MS: String(PRAZO_RUN_ORFA_MS),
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

async function esperarChamadaCount(papel: string, minimo: number, timeoutMs = 30_000): Promise<void> {
  const inicio = Date.now()
  while (Date.now() - inicio < timeoutMs) {
    const chamadas = await lerChamadas(fakes)
    if (contar(chamadas, papel) >= minimo) return
    await dormir(100)
  }
  throw new Error(`não atingiu ${minimo} chamadas de ${papel}`)
}

async function conferirChamadas(esperado: Record<string, number>): Promise<void> {
  // O registrador da memória (07/12/2026) roda em todo aceite e tem teste próprio (tests/registrador.test.ts); sem roteiro,
  // a chamada dele falha e o aceite grava a continuidade do auditor. Aqui só contam os outros papéis.
  const chamadas = (await lerChamadas(fakes)).filter((c) => c.papel !== 'registrador')
  const papeis = ['escritor', 'auditor', 'auditor factual', 'auditor de voz', 'revisor', 'intimidade', 'revisor de ato']
  const real = Object.fromEntries(papeis.map((papel) => [papel, contar(chamadas, papel)]))
  const completo = Object.fromEntries(papeis.map((papel) => [papel, esperado[papel] ?? 0]))
  if (JSON.stringify(real) !== JSON.stringify(completo)) {
    throw new Error(`Chamadas fora do esperado: ${JSON.stringify({ esperado: completo, real })}`)
  }
  const total = Object.values(completo).reduce((a, b) => a + b, 0)
  if (chamadas.length !== total) throw new Error(`Total de chamadas falsas divergente: ${chamadas.length} != ${total}`)
}

async function criarLivroNovo() {
  seqLivro++
  const id = `livro-res-${seqLivro}`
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
  raiz = await pastaTemp('inngest-resiliencia')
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
  const env = ambienteApp()
  for (const cli of ['claude', 'agy']) {
    const caminho = execFileSync('/usr/bin/which', [cli], { env, encoding: 'utf-8' }).trim()
    if (caminho !== join(fakes, 'bin', cli)) throw new Error(`${cli} não é fake: ${caminho}`)
  }
  await subirInngest()
  const build = spawn(process.execPath, ['scripts/build-inngest.mjs'], { cwd: RAIZ, stdio: 'inherit' })
  const code = await new Promise<number | null>((resolve) => build.once('exit', resolve))
  if (code !== 0) throw new Error(`build falhou: ${code}`)
  await subirApp()
}, 90_000)

afterAll(async () => {
  await parar(app)
  await parar(servidor)
  delete process.env.PLOT_DADOS_DIR
  delete process.env.PLOT_LIVROS_DIR
}, 30_000)

beforeEach(async () => {
  await reiniciarFakes(fakes, {})
  await clienteDoBanco().execute('DELETE FROM plot_indisponibilidade').catch(() => undefined)
})

describe('Resiliência do motor Inngest (funções reais)', () => {
  it.each(['SIGTERM', 'SIGKILL'] as const)(
    'reinício com %s enquanto espera o autor: continuação por POST /plot/decidir conclui sem repagar',
    async (sinal) => {
      const livro = await criarLivroNovo()
      await reiniciarFakes(fakes, {
        'claude:escritor': [{ texto: TEXTO_P02 }],
        'claude:auditor factual': [{ json: parecerPass }],
      'claude:auditor de voz': [{ json: { chapterId: 'P02', verdict: 'pass', findings: [], resolutions: [] } }],
      })
      const ini = await post('/plot/capitulos', { livro: livro.id, capitulo: 'P02' })
      expect(ini.status).toBe(202)
      await esperarRunEstado(ini.corpo.runId, 'esperando_autor')
      await conferirChamadas({ escritor: 1, 'auditor factual': 1, 'auditor de voz': 1 })

      await parar(app, 'SIGTERM')
      await parar(servidor, sinal)
      await subirInngest()
      await subirApp()

      expect((await get(`/plot/runs/${ini.corpo.runId}`)).corpo.estado).toBe('esperando_autor')
      const dec = await post('/plot/decidir', { livro: livro.id, decisao: 'aceitar' })
      expect(dec.status).toBe(202)
      const fim = await esperarRunEstado(ini.corpo.runId, 'concluido')
      expect(fim.resultado).toMatchObject({ decisao: 'aceitar', arquivo: 'manuscrito/P02.md' })
      await conferirChamadas({ escritor: 1, 'auditor factual': 1, 'auditor de voz': 1 })
    },
    120_000,
  )

  // Queda real de 07/12/2026 (/tmp/plot-livro-0707, P11): SIGTERM no motor no meio de um step pago. O step lançava
  // `ExecucaoInterrompidaError`, a run falhava (retries: 0) e o estado local ficava `em_execucao` para sempre. Agora a
  // interrupção é retentável: o Inngest repete o step quando o motor volta. A ausência longa (45 s) passa da espera
  // de 15 s do `RetryAfterError`: a repetição chega sem worker ligado e tem de esperar o motor voltar.
  it.each([
    { nome: 'volta em 3 s', ausenciaMs: 3_000 },
    { nome: 'volta em 45 s', ausenciaMs: 45_000 },
  ])('SIGTERM no meio de step pago com o servidor Inngest de pé (motor $nome): a run continua sozinha', async ({ ausenciaMs }) => {
    const livro = await criarLivroNovo()
    await reiniciarFakes(fakes, {
      'claude:escritor': [{ texto: TEXTO_P02 }],
      'claude:auditor factual': [
        { json: parecerPass, esperaMs: 30_000 },
        { json: parecerPass },
      ],
      'claude:auditor de voz': [{ json: { chapterId: 'P02', verdict: 'pass', findings: [], resolutions: [] } }],
    })
    const ini = await post('/plot/capitulos', { livro: livro.id, capitulo: 'P02' })
    expect(ini.status).toBe(202)
    await esperarChamadaCount('auditor factual', 1)

    await parar(app, 'SIGTERM')
    await dormir(ausenciaMs)
    const local = await clienteDoBanco().execute({ sql: 'SELECT estado FROM plot_runs WHERE sessao_id = ?', args: [ini.corpo.runId] })
    expect(local.rows[0]?.estado).toBe('em_execucao')
    await subirApp()

    // Nenhuma ação do operador: o Inngest repete o step interrompido e a run segue até o fim.
    const fim = await esperarRunEstado(ini.corpo.runId, 'esperando_autor', 150_000)
    expect(fim.espera).toMatchObject({ capitulo: 'P02', veredito: 'pass' })
    await conferirChamadas({ escritor: 1, 'auditor factual': 2, 'auditor de voz': 1 })
  }, 240_000)

  // O servidor Inngest também para (como no `systemctl --user stop plot-motor-inngest`). No `inngest-cli start` 1.53.0
  // com o Redis embutido, o reinício perde a fila: a repetição agendada do step nunca chega e a run fica `Running` sem
  // fim no Inngest. A run local não falha; a retomada confere o Inngest e, passado o prazo da repetição, retoma direto,
  // sem cancelar antes, reaproveitando o recibo do escritor.
  it.each(['SIGTERM', 'SIGKILL'] as const)(
    'motor (SIGTERM) e servidor Inngest (%s) param no meio de step pago: a retomada direta reaproveita o recibo e conclui',
    async (sinal) => {
      const livro = await criarLivroNovo()
      await reiniciarFakes(fakes, {
        'claude:escritor': [{ texto: TEXTO_P02 }],
        'claude:auditor factual': [
          { json: parecerPass, esperaMs: 30_000 },
          { json: parecerPass },
        ],
        'claude:auditor de voz': [{ json: { chapterId: 'P02', verdict: 'pass', findings: [], resolutions: [] } }],
      })
      const ini = await post('/plot/capitulos', { livro: livro.id, capitulo: 'P02' })
      expect(ini.status).toBe(202)
      await esperarChamadaCount('auditor factual', 1)
      const recs = await clienteDoBanco().execute({
        sql: 'SELECT efeito, valido FROM plot_recibos WHERE run = ? ORDER BY rowid',
        args: [ini.corpo.runId],
      })
      expect(recs.rows).toEqual([{ efeito: 'escrever', valido: 1 }])

      const desligouEm = Date.now()
      await parar(app, 'SIGTERM')
      await parar(servidor, sinal)
      await subirInngest()
      await subirApp()

      // A run não falhou; dentro do prazo o Inngest ainda poderia repetir o step, e a retomada recusa.
      expect((await get(`/plot/runs/${ini.corpo.runId}`)).corpo.estado).toBe('em_execucao')
      expect(Date.now() - desligouEm).toBeLessThan(PRAZO_RUN_ORFA_MS)
      expect((await post(`/plot/runs/${ini.corpo.runId}/retomar`)).status).toBe(409)

      await dormir(Math.max(0, desligouEm + PRAZO_RUN_ORFA_MS + 1_000 - Date.now()))
      const ret = await post(`/plot/runs/${ini.corpo.runId}/retomar`)
      expect(ret.status).toBe(202)
      await esperarRunEstado(ini.corpo.runId, 'esperando_autor', 120_000)
      await conferirChamadas({ escritor: 1, 'auditor factual': 2, 'auditor de voz': 1 })
      expect((await post(`/plot/runs/${ini.corpo.runId}/retomar`)).status).toBe(409)
    },
    240_000,
  )

  it(
    'queda seca (SIGKILL simultâneo no motor e no Inngest) no meio de step pago: arranque marca órfã e retomada conclui sem repagar',
    async () => {
      const livro = await criarLivroNovo()
      await reiniciarFakes(fakes, {
        'claude:escritor': [{ texto: TEXTO_P02 }],
        'claude:auditor factual': [
          { json: parecerPass, esperaMs: 30_000 },
          { json: parecerPass },
        ],
        'claude:auditor de voz': [{ json: { chapterId: 'P02', verdict: 'pass', findings: [], resolutions: [] } }],
      })
      const ini = await post('/plot/capitulos', { livro: livro.id, capitulo: 'P02' })
      expect(ini.status).toBe(202)
      await esperarChamadaCount('auditor factual', 1)

      await Promise.all([parar(app, 'SIGKILL'), parar(servidor, 'SIGKILL')])
      await subirInngest()
      await subirApp()
      const arranqueEm = Date.now()

      const aposArranque = await get(`/plot/runs/${ini.corpo.runId}`)
      expect(aposArranque.corpo.estado).toBe('em_execucao')
      const local = await clienteDoBanco().execute({ sql: 'SELECT payload FROM plot_runs WHERE sessao_id = ?', args: [ini.corpo.runId] })
      const payloadLocal = JSON.parse(String(local.rows[0]?.payload ?? '{}')) as { desligamento?: { origem?: string } }
      expect(payloadLocal.desligamento?.origem).toBe('arranque')
      expect((await post(`/plot/runs/${ini.corpo.runId}/retomar`)).status).toBe(409)

      await dormir(Math.max(0, arranqueEm + PRAZO_RUN_ORFA_MS + 1_000 - Date.now()))
      const ret = await post(`/plot/runs/${ini.corpo.runId}/retomar`)
      expect(ret.status).toBe(202)
      await esperarRunEstado(ini.corpo.runId, 'esperando_autor', 120_000)
      await conferirChamadas({ escritor: 1, 'auditor factual': 2, 'auditor de voz': 1 })
    },
    240_000,
  )

  it('chamada longa de 6 min na função real capitulo conclui sem timeout HTTP 408', async () => {
    const livro = await criarLivroNovo()
    const esperaMs = 6 * 60_000
    await reiniciarFakes(fakes, {
      'claude:escritor': [{ texto: TEXTO_P02, esperaMs }],
      'claude:auditor factual': [{ json: parecerPass }],
      'claude:auditor de voz': [{ json: { chapterId: 'P02', verdict: 'pass', findings: [], resolutions: [] } }],
    })
    const inicio = Date.now()
    const ini = await post('/plot/capitulos', { livro: livro.id, capitulo: 'P02' })
    expect(ini.status).toBe(202)
    const espera = await esperarRunEstado(ini.corpo.runId, 'esperando_autor', 8 * 60_000)
    expect(Date.now() - inicio).toBeGreaterThanOrEqual(esperaMs)
    expect(espera.espera).toMatchObject({ capitulo: 'P02', veredito: 'pass' })
    await conferirChamadas({ escritor: 1, 'auditor factual': 1, 'auditor de voz': 1 })
  }, 9 * 60_000)

  it('orçamento de steps: tetoPassos reduzido força continuação em run nova com o mesmo sessaoId', async () => {
    const livro = await criarLivroNovo()
    await reiniciarFakes(fakes, {
      'claude:escritor': [{ texto: TEXTO_P02 }],
      'claude:auditor factual': [{ json: parecerPass }],
      'claude:auditor de voz': [{ json: { chapterId: 'P02', verdict: 'pass', findings: [], resolutions: [] } }],
    })
    const sessaoId = 'res-orcamento-1'
    const agora = new Date().toISOString()
    await clienteDoBanco().execute({
      sql: `INSERT INTO plot_runs (sessao_id, tipo, livro, capitulo, ciclo, alvo, teto, estado, payload, criado_em, atualizado_em)
            VALUES (?, 'capitulo', ?, 'P02', 0, 0, 0, 'reservada', ?, ?, ?)`,
      args: [sessaoId, livro.id, JSON.stringify({ livro: livro.id, capitulo: 'P02', fase: 'inicio', avisos: [] }), agora, agora],
    })
    await enviarEvento('plot/capitulo.executar', {
      sessaoId,
      livro: livro.id,
      capitulo: 'P02',
      origem: 'inicio',
      parte: 0,
      chaveSingleton: livro.id,
      tetoPassos: 5,
    })
    await esperarRunEstado(sessaoId, 'esperando_autor')
    await conferirChamadas({ escritor: 1, 'auditor factual': 1, 'auditor de voz': 1 })
    const runsCont = await listarRuns()
    const detalhes = await Promise.all(runsCont.slice(0, 15).map((r) => obterRun(r.id)))
    const daSessao = detalhes.filter((d) => {
      const out = d?.output as { sessaoId?: string } | undefined
      return out?.sessaoId === sessaoId
    })
    expect(daSessao.length).toBeGreaterThanOrEqual(2)
    expect(
      daSessao.some((d) => {
        const out = d?.output as { continuacao?: boolean; parte?: number } | undefined
        return out?.continuacao === true && Number(out?.parte) > 0
      }),
    ).toBe(true)
  }, 120_000)
})
