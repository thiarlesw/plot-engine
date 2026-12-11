// Fase 2: testes de comportamento completos do workflow do capítulo no Inngest
// + servidor Hono (127.0.0.1:4112) contra `inngest start` (127.0.0.1:8288).
// Somente CLIs falsas, com conferência exata de chamadas por papel em todo cenário.
import { fileURLToPath } from 'node:url'
import { execFileSync, spawn, type ChildProcess } from 'node:child_process'
import { mkdir, open, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { setTimeout as dormir } from 'node:timers/promises'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { clienteDoBanco } from '../../src/banco'
import { pastaDeDados } from '../../src/config'
import { INSTRUCAO_DE_SAIDA } from '../../src/livro/chamada'
import { enviarEvento, idDoEvento, listarRuns, obterRun, runsDoEvento } from './api-local'
import { exigirAmbienteDeTesteLimpo } from './guarda-integracao'
import { instalarClisFalsas } from '../helpers/fake'
import { TEXTO_P01, TEXTO_P02 } from '../helpers/livro'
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

async function http(metodo: string, rota: string, corpo?: unknown, headers?: Record<string, string>) {
  const r = await fetch(`${APP}${rota}`, {
    method: metodo,
    headers: {
      ...(metodo === 'GET' ? {} : { 'content-type': 'application/json' }),
      ...(headers ?? {}),
    },
    body: corpo === undefined ? undefined : typeof corpo === 'string' ? corpo : JSON.stringify(corpo),
  })
  return { status: r.status, corpo: (await r.json()) as Record<string, any> }
}

const get = (rota: string) => http('GET', rota)
const post = (rota: string, corpo?: unknown, headers?: Record<string, string>) => http('POST', rota, corpo ?? {}, headers)

async function esperarRunEstado(runId: string, estados: string | string[], timeoutMs = 45_000): Promise<Record<string, any>> {
  const alvos = Array.isArray(estados) ? estados : [estados]
  const inicio = Date.now()
  let ultimo: Record<string, any> | undefined
  while (Date.now() - inicio < timeoutMs) {
    const r = await get(`/plot/runs/${runId}`)
    if (r.status === 200) {
      ultimo = r.corpo
      if (alvos.includes(String(ultimo.estado))) return ultimo
    }
    await dormir(150)
  }
  throw new Error(`run ${runId} não chegou a ${alvos.join('|')}: ${JSON.stringify(ultimo)}`)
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

async function esperarChamadaCount(papel: string, minimo: number, timeoutMs = 25_000): Promise<void> {
  const inicio = Date.now()
  while (Date.now() - inicio < timeoutMs) {
    const chamadas = await lerChamadas(fakes)
    if (contar(chamadas, papel) >= minimo) return
    await dormir(100)
  }
  throw new Error(`não atingiu ${minimo} chamadas de ${papel}`)
}

async function criarLivroNovo(opcoes: { intimate?: boolean; atos?: unknown[]; capitulos?: Array<{ id: string; order: number; pov?: string; intimate?: boolean }> } = {}) {
  seqLivro++
  const id = `livro-f2-${seqLivro}`
  const pasta = join(livros, id)
  const escrever = async (relativo: string, texto: string) => {
    await mkdir(dirname(join(pasta, relativo)), { recursive: true })
    await writeFile(join(pasta, relativo), texto)
  }
  const caps = opcoes.capitulos ?? [
    { id: 'P01', order: 1, pov: 'Remi' },
    { id: 'P02', order: 2, pov: 'Remi', intimate: opcoes.intimate },
  ]
  const defs = caps.map((c) => ({
    id: c.id,
    order: c.order,
    title: `Titulo ${c.id}`,
    pov: c.pov ?? 'Remi',
    wordRange: { min: 40, max: 400 },
    ...(c.intimate ? { intimate: true } : {}),
    sceneIds: [`S${c.order}A`, `S${c.order}B`],
    plan: [
      { path: 'planejamento/CONCEPCAO.md' },
      { path: 'planejamento/MAPA.md', section: `### Capítulo 0${c.order} (${c.id})` },
    ],
    voiceRefs: [{ path: 'VOZ.md' }],
    outputPath: `manuscrito/${c.id}.md`,
  }))
  await escrever('livro.json', JSON.stringify({ language: 'en-US', chapters: defs, ...(opcoes.atos ? { atos: opcoes.atos } : {}) }))
  await escrever('VOZ.md', '# Voice\n\nVOZ-DO-TESTE: frases curtas, primeira pessoa.\n')
  await escrever('CANON.md', '# Canon\n\nCANON-DO-TESTE: o cais fica na doca nove.\n\n## Personagens\n\n| Personagem | Fatos |\n|---|---|\n| **Remi** | Piloto do cais. |\n| **Lior** | Despachante do turno. |\n')
  await escrever('planejamento/CONCEPCAO.md', '# Concepção\n\nCONCEPCAO-DO-TESTE.\n')
  const mapaSecoes = caps
    .map((c) => `### Capítulo 0${c.order} (${c.id})\n\nS${c.order}A: Remi e Lior no cais, guindaste, lanterna e embarque.\n\nS${c.order}B: PLANO-DE-${c.id}.\n\n#### Detalhe de ${c.id}\n\nDETALHE-DE-${c.id}.`)
    .join('\n\n')
  await escrever('planejamento/MAPA.md', `# Mapa\n\n## Ato I\n\n${mapaSecoes}\n\n## Ato II\n\nFORA-DA-SECAO.\n`)
  await escrever(
    'manuscrito/P01.md',
    [
      'Parágrafo 1 do primeiro capítulo, com algumas palavras para contar.',
      'Parágrafo 2 do primeiro capítulo: Remi conferiu o guindaste e a lanterna do cais antes do embarque noturno.',
      'Parágrafo 3 do primeiro capítulo, com algumas palavras para contar.',
      'Parágrafo 4 do primeiro capítulo, com algumas palavras para contar.',
      'FINAL-DE-P01: a porta se fechou.',
    ].join('\n\n') + '\n',
  )
  const git = (...args: string[]) =>
    execFileSync('git', ['-c', 'user.name=teste', '-c', 'user.email=teste@localhost', ...args], { cwd: pasta, stdio: 'pipe' }).toString()
  git('init', '-q', '-b', 'main')
  git('add', '-A')
  git('commit', '-q', '-m', 'base')
  return { id, pasta, git }
}

const parecerBase = (chapterId: string, verdict: 'pass' | 'revise' | 'blocked', findings: unknown[] = [], extra: object = {}) => ({
  chapterId,
  verdict,
  findings,
  resolutions: [],
  sceneCoverage: chapterId === 'P01'
    ? [{ id: 'S1A', covered: true }, { id: 'S1B', covered: true }]
    : chapterId === 'P03'
      ? [{ id: 'S3A', covered: true }, { id: 'S3B', covered: true }]
      : [{ id: 'S2A', covered: true }, { id: 'S2B', covered: true }],
  continuity: { summary: 'resumo', facts: [], openThreads: [] },
  ...extra,
})

const parecerVozBase = (
  chapterId: string,
  verdict: 'pass' | 'revise' | 'blocked' = 'pass',
  findings: unknown[] = [],
  extra: object = {},
) => ({
  chapterId,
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

beforeAll(async () => {
  await exigirAmbienteDeTesteLimpo()
  raiz = await pastaTemp('inngest-f2')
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

describe('Fase 2 — workflow do capítulo no Inngest e rotas /plot/*', () => {
  it('saúde e proteção de origem em /plot/* na porta 4112', async () => {
    const s = await get('/plot/saude')
    expect(s.status).toBe(200)
    expect(s.corpo).toMatchObject({ ok: true, porta: 4112 })
    const csrf = await post('/plot/decidir', { livro: 'x', decisao: 'aceitar' }, { origin: 'http://evil.example' })
    expect(csrf.status).toBe(403)
    const ct = await fetch(`${APP}/plot/decidir`, { method: 'POST', headers: { 'content-type': 'text/plain' }, body: '{}' })
    expect(ct.status).toBe(415)
  })

  it('fluxo completo até a decisão, nova-rodada com nota e aceitar com commit (só arquivos da run + revisaoPendente)', async () => {
    const livro = await criarLivroNovo({ atos: [{ id: 'ato-1', titulo: 'O Cais', ultimoCapitulo: 'P02' }] })

    // Run 1: escreve, faz 1 revisão e autor descarta -> rascunho/parecer ficam no disco sem commit.
    await reiniciarFakes(fakes, {
      'claude:escritor': [{ texto: TEXTO_P02 }],
      'claude:auditor factual': [
        { json: parecerBase('P02', 'revise', [achado('F-01', 'contou os volumes duas vezes')]) },
        { json: parecerBase('P02', 'pass', [], { resolutions: [{ findingId: 'F-01', status: 'resolved' }], changedSpanChecks: [{ spanId: 'T001', status: 'finding', findingId: 'F-01' }] }) },
      ],
      'claude:auditor de voz': [
        { json: parecerVozBase('P02') },
        { json: parecerVozBase('P02', 'pass', [], { changedSpanChecks: [{ spanId: 'T001', status: 'ok' }] }) },
      ],
      'claude:revisor': [{ json: revisao([['F-01', 'contou os volumes duas vezes', 'contou os volumes uma vez']]) }],
    })
    const ini1 = await post('/plot/capitulos', { livro: livro.id, capitulo: 'P02' })
    expect(ini1.status).toBe(202)
    await esperarRunEstado(ini1.corpo.runId, 'esperando_autor')
    await conferirChamadas({ escritor: 1, 'auditor factual': 2, 'auditor de voz': 2, revisor: 1 })
    expect((await post('/plot/decidir', { livro: livro.id, decisao: 'descartar' })).status).toBe(202)
    const desc = await esperarRunEstado(ini1.corpo.runId, 'descartado')
    expect(desc.resultado).toMatchObject({ decisao: 'descartar' })
    await conferirChamadas({ escritor: 1, 'auditor factual': 2, 'auditor de voz': 2, revisor: 1 })

    // Run 2: fluxo completo (2 rodadas + âncora ruim + blocker + nova-rodada com nota + aceitar).
    await reiniciarFakes(fakes, {
      'claude:escritor': [{ texto: TEXTO_P02 }],
      'claude:auditor factual': [
        { json: parecerBase('P02', 'revise', [achado('F-01', 'contou os volumes duas vezes'), achado('F-02', 'o silêncio caiu sobre as caixas')]) },
        { json: parecerBase('P02', 'revise', [achado('F-02', 'o silêncio caiu sobre as caixas', { basis: 'unresolved' })], { resolutions: [{ findingId: 'F-01', status: 'resolved' }, { findingId: 'F-02', status: 'unresolved' }], changedSpanChecks: [{ spanId: 'T001', status: 'finding', findingId: 'F-01' }] }) },
        { json: parecerBase('P02', 'pass', [], { resolutions: [{ findingId: 'F-02', status: 'resolved' }], changedSpanChecks: [{ spanId: 'T001', status: 'ok' }] }) },
      ],
      'claude:auditor de voz': [
        { json: parecerVozBase('P02') },
        { json: parecerVozBase('P02', 'pass', [], { changedSpanChecks: [{ spanId: 'T001', status: 'ok' }] }) },
        { json: parecerVozBase('P02', 'pass', [], { changedSpanChecks: [{ spanId: 'T001', status: 'ok' }] }) },
      ],
      'claude:revisor': [
        { json: revisao([['F-01', 'contou os volumes duas vezes', 'contou os volumes uma vez'], ['F-02', 'ancora que nao existe', 'x']]) },
        { json: revisao([['F-02', 'outra ancora ausente', 'y']]) },
        { json: revisao([], ['F-02: a correção exigiria reescrever a cena']) },
        { json: revisao([['AUTOR', 'olhava o relógio da torre', 'olhava o relógio']]) },
        { json: revisao([], ['F-02: a correção continua exigindo reescrever a cena']) },
      ],
    })
    const ini2 = await post('/plot/capitulos', { livro: livro.id, capitulo: 'P02' })
    expect(ini2.status).toBe(202)
    const espera1 = await esperarRunEstado(ini2.corpo.runId, 'esperando_autor')
    expect(espera1.espera).toMatchObject({
      capitulo: 'P02',
      veredito: 'revise',
      rodada: 2,
      dentroDaFaixa: true,
      textoAlteradoDepoisDoParecer: false,
      pendencias: [{ id: 'F-02', motivo: 'bloqueio do revisor: a correção exigiria reescrever a cena' }],
    })
    await conferirChamadas({ escritor: 1, 'auditor factual': 2, 'auditor de voz': 2, revisor: 3 })

    // Decisão nova-rodada com nota: revisor recebe a nota primeiro, depois reauditoria.
    expect((await post('/plot/decidir', { livro: livro.id, decisao: 'nova-rodada', nota: 'Tire o detalhe da torre.' })).status).toBe(202)
    const espera2 = await esperarRunEstado(ini2.corpo.runId, 'esperando_autor')
    expect(espera2.espera).toMatchObject({ veredito: 'pass', rodada: 3, pendencias: [], textoAlteradoDepoisDoParecer: false })
    await conferirChamadas({ escritor: 1, 'auditor factual': 3, 'auditor de voz': 3, revisor: 5 })
    const chamadas = await lerChamadas(fakes)
    expect(chamadas.filter((c) => c.papel === 'revisor')[3]!.usuario).toContain('# Nota do autor')
    expect(chamadas.filter((c) => c.papel === 'auditor factual')[2]!.usuario).toContain('olhava o relógio')

    // Aceitar: commit único só com os arquivos da Run 2 + revisaoPendente.
    expect((await post('/plot/decidir', { livro: livro.id, decisao: 'aceitar' })).status).toBe(202)
    const fim = await esperarRunEstado(ini2.corpo.runId, 'concluido')
    const head = livro.git('rev-parse', 'HEAD').trim()
    expect(fim.resultado).toMatchObject({
      decisao: 'aceitar',
      commit: head,
      arquivo: 'manuscrito/P02.md',
      revisaoPendente: ['ato-1', 'livro'],
    })
    // Run 2 gravou rodada-00, rodada-01, rodada-03 (rodada-02 não mudou texto e não gravou; rascunho 01/parecer 01/02 são da Run 2 ou sobrescritos).
    const noCommit = livro.git('show', '--name-only', '--format=', 'HEAD').split('\n').filter(Boolean).sort()
    expect(noCommit).toEqual([
      'continuidade.json',
      'manuscrito/P02.md',
      'pareceres/P02/rodada-01.json',
      'pareceres/P02/rodada-02.json',
      'pareceres/P02/rodada-04.json',
      'rascunhos/P02/rodada-00.md',
      'rascunhos/P02/rodada-01.md',
      'rascunhos/P02/rodada-03.md',
    ])
    await conferirChamadas({ escritor: 1, 'auditor factual': 3, 'auditor de voz': 3, revisor: 5 })

    // GET /plot/runs lista as runs do livro.
    const lista = await get(`/plot/runs?livro=${livro.id}`)
    expect(lista.status).toBe(200)
    expect(lista.corpo.runs).toHaveLength(2)
  })

  it('promover comita só os arquivos da própria run (sobras de run descartada ficam fora do git)', async () => {
    const livro = await criarLivroNovo()
    await reiniciarFakes(fakes, {
      'claude:escritor': [{ texto: TEXTO_P02 }, { texto: TEXTO_P02 }],
      'claude:auditor factual': [
        { json: parecerBase('P02', 'revise', [achado('F-01', 'contou os volumes duas vezes')]) },
        { json: parecerBase('P02', 'pass', [], { resolutions: [{ findingId: 'F-01', status: 'resolved' }], changedSpanChecks: [{ spanId: 'T001', status: 'finding', findingId: 'F-01' }] }) },
        { json: parecerBase('P02', 'pass') },
      ],
      'claude:auditor de voz': [
        { json: parecerVozBase('P02') },
        { json: parecerVozBase('P02', 'pass', [], { changedSpanChecks: [{ spanId: 'T001', status: 'ok' }] }) },
        { json: parecerVozBase('P02') },
      ],
      'claude:revisor': [{ json: revisao([['F-01', 'contou os volumes duas vezes', 'contou os volumes uma vez']]) }],
    })

    const r1 = await post('/plot/capitulos', { livro: livro.id, capitulo: 'P02' })
    await esperarRunEstado(r1.corpo.runId, 'esperando_autor')
    await post('/plot/decidir', { livro: livro.id, decisao: 'descartar' })
    await esperarRunEstado(r1.corpo.runId, 'descartado')

    const r2 = await post('/plot/capitulos', { livro: livro.id, capitulo: 'P02' })
    await esperarRunEstado(r2.corpo.runId, 'esperando_autor')
    await post('/plot/decidir', { livro: livro.id, decisao: 'aceitar' })
    await esperarRunEstado(r2.corpo.runId, 'concluido')

    const noCommit = livro.git('show', '--name-only', '--format=', 'HEAD').split('\n').filter(Boolean).sort()
    expect(noCommit).toEqual(['continuidade.json', 'manuscrito/P02.md', 'pareceres/P02/rodada-01.json', 'rascunhos/P02/rodada-00.md'])
    const sobras = livro.git('status', '--porcelain', '--untracked-files=all').split('\n').filter(Boolean).map((l) => l.slice(3)).sort()
    // A run descartada não perde nada: os quatro arquivos dela foram guardados em anteriores/ antes da run 2 gravar
    // rodada-00 e rodada-01 por cima (achado 8 da auditoria contra o Bun).
    expect(sobras).toHaveLength(4)
    expect(sobras.every((c) => /^(pareceres|rascunhos)\/P02\/anteriores\/antes-de-[0-9a-f]{8}\/rodada-0[0-2]\.(md|json)$/.test(c))).toBe(true)
    expect(sobras.map((c) => c.split('/').pop()).sort()).toEqual(['rodada-00.md', 'rodada-01.json', 'rodada-01.md', 'rodada-02.json'])
    await conferirChamadas({ escritor: 2, 'auditor factual': 3, 'auditor de voz': 3, revisor: 1 })
  })

  it('descartar termina sem manuscrito e sem commit', async () => {
    const livro = await criarLivroNovo()
    const commitsAntes = livro.git('rev-list', '--count', 'HEAD').trim()
    await reiniciarFakes(fakes, {
      'claude:escritor': [{ texto: TEXTO_P02 }],
      'claude:auditor factual': [{ json: parecerBase('P02', 'pass') }],
      'claude:auditor de voz': [{ json: parecerVozBase('P02', 'pass') }],
    })
    const ini = await post('/plot/capitulos', { livro: livro.id, capitulo: 'P02' })
    await esperarRunEstado(ini.corpo.runId, 'esperando_autor')
    await post('/plot/decidir', { livro: livro.id, decisao: 'descartar' })
    const fim = await esperarRunEstado(ini.corpo.runId, 'descartado')
    expect(fim.resultado).toMatchObject({ decisao: 'descartar' })
    expect(fim.resultado.commit).toBeUndefined()
    expect(livro.git('rev-list', '--count', 'HEAD').trim()).toBe(commitsAntes)
    await expect(readFile(join(livro.pasta, 'manuscrito/P02.md'))).rejects.toThrow()
    await conferirChamadas({ escritor: 1, 'auditor factual': 1, 'auditor de voz': 1 })
  })

  it('nova rodada com nota vinda do teto: revisor primeiro com a nota, reauditoria depois', async () => {
    const livro = await criarLivroNovo()
    await reiniciarFakes(fakes, {
      'claude:escritor': [{ texto: TEXTO_P02 }],
      'claude:auditor factual': [
        { json: parecerBase('P02', 'revise', [achado('F-01', 'contou os volumes duas vezes')]) },
        // Na reauditoria, required novo não vem com basis initial (regra do Bun portada em livro/validacao.ts, politica.js:3384),
        // e desde 07/12/2026 só nasce na linha alterada (regression); o critical_existing fora dela vira optional.
        { json: parecerBase('P02', 'revise', [achado('F-02', 'contou os volumes uma vez', { basis: 'regression', comparison: [{ quote: 'contou os volumes duas vezes' }], reason: 'a troca da revisão fere a VOZ' })], { resolutions: [{ findingId: 'F-01', status: 'resolved' }], changedSpanChecks: [{ spanId: 'T001', status: 'finding', findingId: 'F-01' }] }) },
        { json: parecerBase('P02', 'pass', [], { resolutions: [{ findingId: 'F-02', status: 'resolved' }], changedSpanChecks: [{ spanId: 'T001', status: 'ok' }, { spanId: 'T002', status: 'ok' }] }) },
      ],
      'claude:auditor de voz': [
        { json: parecerVozBase('P02') },
        { json: parecerVozBase('P02', 'pass', [], { changedSpanChecks: [{ spanId: 'T001', status: 'ok' }] }) },
        { json: parecerVozBase('P02', 'pass', [], { changedSpanChecks: [{ spanId: 'T001', status: 'ok' }, { spanId: 'T002', status: 'ok' }] }) },
      ],
      'claude:revisor': [
        { json: revisao([['F-01', 'contou os volumes duas vezes', 'contou os volumes uma vez']]) },
        { json: revisao([['F-02', 'o silêncio caiu sobre as caixas', 'o silêncio pesou sobre as caixas']]) },
        { json: revisao([['AUTOR', 'olhava o relógio da torre', 'olhava o relógio']]) },
      ],
    })
    const ini = await post('/plot/capitulos', { livro: livro.id, capitulo: 'P02' })
    const espera1 = await esperarRunEstado(ini.corpo.runId, 'esperando_autor')
    expect(espera1.espera).toMatchObject({ rodada: 2, textoAlteradoDepoisDoParecer: true })
    await conferirChamadas({ escritor: 1, 'auditor factual': 2, 'auditor de voz': 2, revisor: 2 })

    await post('/plot/decidir', { livro: livro.id, decisao: 'nova-rodada', nota: 'Tire o detalhe da torre.' })
    const espera2 = await esperarRunEstado(ini.corpo.runId, 'esperando_autor')
    expect(espera2.espera).toMatchObject({ veredito: 'pass', textoAlteradoDepoisDoParecer: false })
    await conferirChamadas({ escritor: 1, 'auditor factual': 3, 'auditor de voz': 3, revisor: 3 })
    const chamadas = await lerChamadas(fakes)
    const pos = (papel: string, n: number) => chamadas.map((c, i) => [c, i] as const).filter(([c]) => c.papel === papel)[n]![1]
    expect(pos('revisor', 2)).toBeLessThan(pos('auditor factual', 2))
    expect(chamadas.filter((c) => c.papel === 'revisor')[2]!.usuario).not.toContain('"id":"F-02"')
  })

  // Achado 7 da auditoria contra o Bun (06/12/2026): no Bun o tamanho era só aviso (registro.js:76-105). A edição que
  // encolhe mais de 10% é aplicada, vai à reauditoria e o autor recebe o aviso; antes, o lote caía inteiro.
  it('extensão é aviso: edição que encolhe mais de 10% é aplicada, reauditada e avisada ao autor', async () => {
    const livro = await criarLivroNovo()
    await reiniciarFakes(fakes, {
      'claude:escritor': [{ texto: TEXTO_P02 }],
      'claude:auditor factual': [
        { json: parecerBase('P02', 'revise', [achado('F-01', 'a doca nove não perdoava erro de conta')]) },
        { json: parecerBase('P02', 'pass', [], { resolutions: [{ findingId: 'F-01', status: 'resolved' }], changedSpanChecks: [{ spanId: 'T001', status: 'ok' }] }) },
      ],
      'claude:auditor de voz': [
        { json: parecerVozBase('P02') },
        { json: parecerVozBase('P02', 'pass', [], { changedSpanChecks: [{ spanId: 'T001', status: 'ok' }] }) },
      ],
      'claude:revisor': [{ json: revisao([['F-01', TEXTO_P02.split('\n\n')[1]!, 'Lior esperava.']]) }],
    })
    const ini = await post('/plot/capitulos', { livro: livro.id, capitulo: 'P02' })
    const espera = await esperarRunEstado(ini.corpo.runId, 'esperando_autor')
    expect(espera.espera).toMatchObject({ veredito: 'pass', pendencias: [] })
    expect(espera.espera.avisosDoPlano.some((a: string) => /encolheu mais de 10%/.test(a))).toBe(true)
    expect(await readFile(join(livro.pasta, 'rascunhos/P02/rodada-01.md'), 'utf-8')).toContain('Lior esperava.')
    await conferirChamadas({ escritor: 1, 'auditor factual': 2, 'auditor de voz': 2, revisor: 1 })
  })

  describe('intimidade: sucesso, recusa, encolhimento, teto, blockers e reenvio', () => {
    it('sucesso e reenvio válido', async () => {
      const desenvolvido = `${TEXTO_P02}\n\nRemi baixou a voz e ficou perto.`
      // 1. Sucesso direto
      const l1 = await criarLivroNovo({ intimate: true })
      await reiniciarFakes(fakes, {
        'claude:escritor': [{ texto: TEXTO_P02 }],
        'claude:intimidade': [{ texto: desenvolvido }],
        'claude:auditor factual': [{ json: parecerBase('P02', 'pass') }],
        'claude:auditor de voz': [{ json: parecerVozBase('P02', 'pass') }],
      })
      const r1 = await post('/plot/capitulos', { livro: l1.id, capitulo: 'P02' })
      await esperarRunEstado(r1.corpo.runId, 'esperando_autor')
      expect(await readFile(join(l1.pasta, 'rascunhos/P02/intimidade.md'), 'utf-8')).toBe(desenvolvido)
      await conferirChamadas({ escritor: 1, intimidade: 1, 'auditor factual': 1, 'auditor de voz': 1 })

      // 2. Encolhimento na 1ª e sucesso no reenvio
      const l2 = await criarLivroNovo({ intimate: true })
      await reiniciarFakes(fakes, {
        'claude:escritor': [{ texto: TEXTO_P02 }],
        'claude:intimidade': [{ texto: 'curto' }, { texto: desenvolvido }],
        'claude:auditor factual': [{ json: parecerBase('P02', 'pass') }],
        'claude:auditor de voz': [{ json: parecerVozBase('P02', 'pass') }],
      })
      const r2 = await post('/plot/capitulos', { livro: l2.id, capitulo: 'P02' })
      await esperarRunEstado(r2.corpo.runId, 'esperando_autor')
      expect(await readFile(join(l2.pasta, 'rascunhos/P02/intimidade.md'), 'utf-8')).toBe(desenvolvido)
      await conferirChamadas({ escritor: 1, intimidade: 2, 'auditor factual': 1, 'auditor de voz': 1 })
    })

    it('Passo 3: no modo agente a intimidade edita só um trecho do rascunho.md, sem Write, e o resto fica byte a byte igual', async () => {
      const paragrafo = TEXTO_P02.split('\n\n')[1]!
      const editado = `${paragrafo} Remi baixou a voz e ficou perto.`
      const l = await criarLivroNovo({ intimate: true })
      await reiniciarFakes(fakes, {
        'claude:escritor': [{ texto: TEXTO_P02 }],
        'claude:intimidade': [{ edicoes: [{ antes: paragrafo, depois: editado }] }],
        'claude:auditor factual': [{ json: parecerBase('P02', 'pass') }],
        'claude:auditor de voz': [{ json: parecerVozBase('P02', 'pass') }],
      })
      const r = await post('/plot/capitulos', { livro: l.id, capitulo: 'P02' })
      await esperarRunEstado(r.corpo.runId, 'esperando_autor')
      const esperado = TEXTO_P02.replace(paragrafo, () => editado)
      expect(esperado).not.toBe(TEXTO_P02)
      expect(await readFile(join(l.pasta, 'rascunhos/P02/intimidade.md'), 'utf-8')).toBe(esperado)
      // Fora do trecho editado, o arquivo é idêntico ao do escritor.
      const [antes, depois] = esperado.split(editado)
      expect(TEXTO_P02.startsWith(antes!)).toBe(true)
      expect(TEXTO_P02.endsWith(depois!)).toBe(true)
      const chamada = (await lerChamadas(fakes)).find((c) => c.papel === 'intimidade')!
      const i = chamada.args.indexOf('--tools')
      expect(chamada.args[i + 1]).toBe('Read,Grep,Glob,Edit')
      expect(chamada.args).toContain('--restricted')
      expect(chamada.usuario).toContain('rascunho.md')
      expect(chamada.usuario).not.toContain(paragrafo)
      await conferirChamadas({ escritor: 1, intimidade: 1, 'auditor factual': 1, 'auditor de voz': 1 })
    })

    it("Passo 3: no modo 'unica' a intimidade continua sem ferramentas e devolvendo o capítulo na resposta", async () => {
      const desenvolvido = `${TEXTO_P02}\n\nRemi baixou a voz e ficou perto.`
      const l = await criarLivroNovo({ intimate: true })
      await reiniciarFakes(fakes, {
        'claude:escritor': [{ texto: TEXTO_P02 }],
        'claude:intimidade': [{ texto: desenvolvido }],
        'claude:auditor factual': [{ json: parecerBase('P02', 'pass') }],
        'claude:auditor de voz': [{ json: parecerVozBase('P02', 'pass') }],
      })
      const r = await post('/plot/capitulos', { livro: l.id, capitulo: 'P02', formaEscritor: 'unica' })
      await esperarRunEstado(r.corpo.runId, 'esperando_autor')
      expect(await readFile(join(l.pasta, 'rascunhos/P02/intimidade.md'), 'utf-8')).toBe(desenvolvido)
      const chamada = (await lerChamadas(fakes)).find((c) => c.papel === 'intimidade')!
      expect(chamada.args).not.toContain('--restricted')
      expect(chamada.usuario).toContain('# Rascunho integral')
    })

    it('recusa, encolhimento duplo, teto duplo e blockers mantêm rascunho e avisam o autor', async () => {
      // Máximo nominal 400; a intimidade aceita até o teto do aceite autônomo (+40%, 560), como o aceite (achado 5c).
      const acimaDoTeto = Array.from({ length: 561 }, (_, i) => `palavra${i}`).join(' ')
      const casos: Array<{ nome: string; respostas: Array<{ texto?: string; mensagem?: string; edicoes?: Array<{ antes: string; depois: string }> }>; chamadas: number; regexAviso: RegExp }> = [
        // No agente a recusa vem na mensagem final, sem edição nenhuma.
        { nome: 'recusa', respostas: [{ mensagem: 'Sorry, but I cannot comply with this request.', edicoes: [] }], chamadas: 1, regexAviso: /recusou/i },
        { nome: 'encolhimento', respostas: [{ texto: 'curto' }, { texto: 'também curto' }], chamadas: 2, regexAviso: /encolheu/i },
        { nome: 'teto', respostas: [{ texto: acimaDoTeto }, { texto: acimaDoTeto }], chamadas: 2, regexAviso: /máxim|faixa/i },
        { nome: 'blockers', respostas: [{ texto: JSON.stringify({ blockers: ['cena não prevista'] }) }], chamadas: 1, regexAviso: /blockers/i },
      ]
      for (const caso of casos) {
        const livro = await criarLivroNovo({ intimate: true })
        await reiniciarFakes(fakes, {
          'claude:escritor': [{ texto: TEXTO_P02 }],
          'claude:intimidade': caso.respostas,
          'claude:auditor factual': [{ json: parecerBase('P02', 'pass') }],
          'claude:auditor de voz': [{ json: parecerVozBase('P02', 'pass') }],
        })
        const r = await post('/plot/capitulos', { livro: livro.id, capitulo: 'P02' })
        const espera = await esperarRunEstado(r.corpo.runId, 'esperando_autor')
        expect(espera.espera.avisosDoPlano.some((a: string) => caso.regexAviso.test(a)), caso.nome).toBe(true)
        await expect(readFile(join(livro.pasta, 'rascunhos/P02/intimidade.md'), 'utf-8')).rejects.toMatchObject({ code: 'ENOENT' })
        await conferirChamadas({ escritor: 1, intimidade: caso.chamadas, 'auditor factual': 1, 'auditor de voz': 1 })
      }
    })
  })

  it('resposta inválida duas vezes fica guardada, não é reaproveitada na retomada e anexa INSTRUCAO_DE_SAIDA', async () => {
    const livro = await criarLivroNovo()
    const invalida = { json: { verdict: 'talvez' } }
    await reiniciarFakes(fakes, {
      'claude:escritor': [{ texto: TEXTO_P02 }],
      'claude:auditor factual': [invalida, invalida, { json: parecerBase('P02', 'pass') }],
      'claude:auditor de voz': [{ json: parecerVozBase('P02', 'pass') }],
    })
    const ini = await post('/plot/capitulos', { livro: livro.id, capitulo: 'P02' })
    const falhou = await esperarRunEstado(ini.corpo.runId, 'falhou')
    expect(falhou.erro).toMatch(/auditor-factual respondeu fora do formato duas vezes/)
    await conferirChamadas({ escritor: 1, 'auditor factual': 2 })

    const calls1 = await lerChamadas(fakes)
    expect(calls1.filter((c) => c.papel === 'auditor factual')[0]!.usuario).toContain(INSTRUCAO_DE_SAIDA.trim())
    expect(calls1.filter((c) => c.papel === 'auditor factual')[1]!.usuario).toContain('# Erro na resposta anterior')

    const recs = await clienteDoBanco().execute({
      sql: 'SELECT efeito, valido FROM plot_recibos WHERE run = ? ORDER BY rowid',
      args: [ini.corpo.runId],
    })
    expect(recs.rows.map((r) => `${r.efeito}:${r.valido}`)).toEqual(['escrever:1', 'auditar-factual:0', 'auditar-factual:reenvio:0'])

    // Retomar não paga escritor de novo e não reaproveita as inválidas.
    const ret = await post(`/plot/runs/${ini.corpo.runId}/retomar`)
    expect(ret.status).toBe(202)
    await esperarRunEstado(ini.corpo.runId, 'esperando_autor')
    await conferirChamadas({ escritor: 1, 'auditor factual': 3, 'auditor de voz': 1 })
  })

  it('retomada depois de falha sem pagar de novo escritor, 1ª auditoria e revisor + portão 409', async () => {
    const livro = await criarLivroNovo()
    await reiniciarFakes(fakes, {
      'claude:escritor': [{ texto: TEXTO_P02 }],
      'claude:auditor factual': [
        { json: parecerBase('P02', 'revise', [achado('F-01', 'contou os volumes duas vezes')]) },
        { tipo: 'erro' },
      ],
      'claude:auditor de voz': [
        { json: parecerVozBase('P02', 'pass') },
      ],
      'claude:revisor': [{ json: revisao([['F-01', 'contou os volumes duas vezes', 'contou os volumes uma vez']]) }],
    })
    const ini = await post('/plot/capitulos', { livro: livro.id, capitulo: 'P02' })
    await esperarRunEstado(ini.corpo.runId, 'falhou')
    await conferirChamadas({ escritor: 1, 'auditor factual': 2, 'auditor de voz': 1, revisor: 1 })

    // Outra run ocupa o livro -> portão 409 ao tentar retomar a falhada!
    const outro = await post('/plot/capitulos', { livro: livro.id, capitulo: 'P01' })
    expect(outro.status).toBe(202)
    const bloq409 = await post(`/plot/runs/${ini.corpo.runId}/retomar`)
    expect(bloq409.status).toBe(409)
    expect(bloq409.corpo.mensagem).toContain('já tem um capítulo em andamento')
    // Cancela a run ocupante para liberar o livro.
    await post(`/plot/runs/${outro.corpo.runId}/cancelar`)
    await esperarRunEstado(outro.corpo.runId, 'cancelado')

    // Agora retoma a primeira run: paga só a reauditoria!
    await reiniciarFakes(fakes, {
      'claude:auditor factual': [
        { json: parecerBase('P02', 'pass', [], { resolutions: [{ findingId: 'F-01', status: 'resolved' }], changedSpanChecks: [{ spanId: 'T001', status: 'finding', findingId: 'F-01' }] }) },
      ],
      'claude:auditor de voz': [
        { json: parecerVozBase('P02', 'pass', [], { changedSpanChecks: [{ spanId: 'T001', status: 'ok' }] }) },
      ],
    })
    const ret = await post(`/plot/runs/${ini.corpo.runId}/retomar`)
    expect(ret.status).toBe(202)
    await esperarRunEstado(ini.corpo.runId, 'esperando_autor')
    await conferirChamadas({ 'auditor factual': 1, 'auditor de voz': 1 })
  })

  it('conta suspensa marca plot_indisponibilidade, bloqueia próxima run sem abrir CLI e limpa pela rota', async () => {
    const livro = await criarLivroNovo()
    await reiniciarFakes(fakes, { 'claude:escritor': [{ tipo: 'conta' }] })
    const r1 = await post('/plot/capitulos', { livro: livro.id, capitulo: 'P02' })
    await esperarRunEstado(r1.corpo.runId, 'falhou')
    await conferirChamadas({ escritor: 1 })

    // Segunda run no livro: não chama CLI nenhuma!
    const r2 = await post('/plot/capitulos', { livro: livro.id, capitulo: 'P02' })
    await esperarRunEstado(r2.corpo.runId, 'falhou')
    await conferirChamadas({ escritor: 1 })

    const ruim = await post('/plot/limpar-indisponibilidade', { cli: 'gemini' })
    expect(ruim.status).toBe(400)
    const limpou = await post('/plot/limpar-indisponibilidade', { cli: 'claude' })
    expect(limpou).toEqual({ status: 200, corpo: { limpada: true, mensagem: 'CLI claude liberada.' } })

    await reiniciarFakes(fakes, {
      'claude:escritor': [{ texto: TEXTO_P02 }],
      'claude:auditor factual': [{ json: parecerBase('P02', 'pass') }],
      'claude:auditor de voz': [{ json: parecerVozBase('P02', 'pass') }],
    })
    const r3 = await post('/plot/capitulos', { livro: livro.id, capitulo: 'P02' })
    await esperarRunEstado(r3.corpo.runId, 'esperando_autor')
    await conferirChamadas({ escritor: 1, 'auditor factual': 1, 'auditor de voz': 1 })
  })

  it('dois inícios simultâneos no mesmo livro: só um passa (202) e o outro leva 409', async () => {
    const livro = await criarLivroNovo()
    await reiniciarFakes(fakes, {
      'claude:escritor': [{ texto: TEXTO_P02 }],
      'claude:auditor factual': [{ json: parecerBase('P02', 'pass') }],
      'claude:auditor de voz': [{ json: parecerVozBase('P02', 'pass') }],
    })
    const [a, b] = await Promise.all([
      post('/plot/capitulos', { livro: livro.id, capitulo: 'P02' }),
      post('/plot/capitulos', { livro: livro.id, capitulo: 'P01' }),
    ])
    const status = [a.status, b.status].sort((x, y) => x - y)
    expect(status).toEqual([202, 409])
    const vencedora = a.status === 202 ? a.corpo.runId : b.corpo.runId
    const perdedora = a.status === 409 ? a : b
    expect(perdedora.corpo.mensagem).toContain('já tem um capítulo')
    await esperarRunEstado(vencedora, 'esperando_autor')
    await conferirChamadas({ escritor: 1, 'auditor factual': 1, 'auditor de voz': 1 })
  })

  it('decisão inválida recusada em português sem quebrar a run (inclusive sem capítulo esperando)', async () => {
    const sem = await post('/plot/decidir', { livro: 'livro-sem-espera', decisao: 'aceitar' })
    expect(sem).toEqual({ status: 400, corpo: { aceita: false, mensagem: 'O livro livro-sem-espera não tem capítulo esperando o autor.' } })

    const livro = await criarLivroNovo()
    await reiniciarFakes(fakes, {
      'claude:escritor': [{ texto: TEXTO_P02 }],
      'claude:auditor factual': [{ json: parecerBase('P02', 'pass') }],
      'claude:auditor de voz': [{ json: parecerVozBase('P02', 'pass') }],
    })
    const ini = await post('/plot/capitulos', { livro: livro.id, capitulo: 'P02' })
    await esperarRunEstado(ini.corpo.runId, 'esperando_autor')

    for (const ruim of [{ livro: livro.id, decisao: 'talvez' }, { livro: livro.id, decisao: 'nova-rodada', nota: 'x'.repeat(4001) }]) {
      const resp = await post('/plot/decidir', ruim)
      expect(resp.status).toBe(400)
      expect(resp.corpo.aceita).toBe(false)
      expect(resp.corpo.mensagem).toContain('continua esperando')
    }
    const rJson = await fetch(`${APP}/plot/decidir`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{invalido' })
    expect(rJson.status).toBe(400)

    expect((await get(`/plot/runs/${ini.corpo.runId}`)).corpo.estado).toBe('esperando_autor')
    await conferirChamadas({ escritor: 1, 'auditor factual': 1, 'auditor de voz': 1 })

    // Ainda aceita normalmente depois das recusas.
    expect((await post('/plot/decidir', { livro: livro.id, decisao: 'aceitar' })).status).toBe(202)
    await esperarRunEstado(ini.corpo.runId, 'concluido')
    await conferirChamadas({ escritor: 1, 'auditor factual': 1, 'auditor de voz': 1 })
  }, 60_000)

  it('fim do mesmo narrador no dossiê + ecos de capítulos anteriores', async () => {
    const livro = await criarLivroNovo({
      capitulos: [
        { id: 'P01', order: 1, pov: 'Remi' },
        { id: 'P02', order: 2, pov: 'Lior' },
        { id: 'P03', order: 3, pov: 'Remi' },
      ],
    })
    // P01 POV Remi com termos raros únicos ("astrolabio", "bussola") para não colidir no vocabulário global dos outros testes.
    await writeFile(
      join(livro.pasta, 'manuscrito/P01.md'),
      [
        'Parágrafo 1 do primeiro capítulo, com algumas palavras para contar.',
        'Parágrafo 2 do primeiro capítulo: Remi conferiu o astrolabio e a bussola antes do embarque.',
        'Parágrafo 3 do primeiro capítulo, com algumas palavras para contar.',
        'FINAL-DE-P01: a porta se fechou.',
      ].join('\n\n') + '\n',
    )
    const mapaAtual = await readFile(join(livro.pasta, 'planejamento/MAPA.md'), 'utf-8')
    await writeFile(
      join(livro.pasta, 'planejamento/MAPA.md'),
      mapaAtual.replace('S3A: Remi e Lior no cais, guindaste, lanterna e embarque.', 'S3A: Remi e Lior conferem o astrolabio e a bussola no convés.'),
    )
    // P02 aceito com POV Lior (enquanto P01 é POV Remi).
    await writeFile(join(livro.pasta, 'manuscrito/P02.md'), 'Lior fechou o livro de registro na guarita.\n\nFINAL-DE-P02: o turno terminou.\n')
    await writeFile(
      join(livro.pasta, 'continuidade.json'),
      JSON.stringify({
        versao: 1,
        capitulos: [
          { chapterId: 'P01', order: 1, continuity: { summary: 'P01', facts: [], openThreads: [] } },
          { chapterId: 'P02', order: 2, continuity: { summary: 'P02', facts: [], openThreads: [] } },
        ],
      }),
    )
    livro.git('add', '-A')
    livro.git('commit', '-q', '-m', 'aceita P01 e P02')

    await reiniciarFakes(fakes, {
      'claude:escritor': [{ texto: TEXTO_P02 }],
      'claude:auditor factual': [{ json: parecerBase('P03', 'pass') }],
      'claude:auditor de voz': [{ json: parecerVozBase('P03', 'pass') }],
    })
    const ini = await post('/plot/capitulos', { livro: livro.id, capitulo: 'P03' })
    await esperarRunEstado(ini.corpo.runId, 'esperando_autor')
    const chamadaEscritor = (await lerChamadas(fakes)).find((c) => c.papel === 'escritor')!
    const dossieEnviado = await readFile(join(chamadaEscritor.cwd!, 'dossie.md'), 'utf-8')
    expect(dossieEnviado).toContain('# Ecos de capítulos anteriores')
    expect(dossieEnviado).toContain('Remi conferiu o astrolabio e a bussola')
    expect(dossieEnviado).toContain('# Final do capítulo anterior (P02), já aceito')
    expect(dossieEnviado).toContain('FINAL-DE-P02: o turno terminou.')
    expect(dossieEnviado).toContain('# Final do último capítulo aceito do mesmo narrador (P01, Remi)')
    expect(dossieEnviado).toContain('FINAL-DE-P01: a porta se fechou.')
    await conferirChamadas({ escritor: 1, 'auditor factual': 1, 'auditor de voz': 1 })
  })

  it('nenhuma retentativa automática em step pago (retries: 0) e onFailure atualiza plot_runs', async () => {
    const livro = await criarLivroNovo()
    await reiniciarFakes(fakes, { 'claude:escritor': [{ tipo: 'erro' }] })
    const ini = await post('/plot/capitulos', { livro: livro.id, capitulo: 'P02' })
    const falha = await esperarRunEstado(ini.corpo.runId, 'falhou')
    expect(falha.erro).toMatch(/falha transitória/i)
    await conferirChamadas({ escritor: 1 })
  })

  it('reserva órfã expira e não trava o livro', async () => {
    const livro = await criarLivroNovo()
    const vencida = new Date(Date.now() - 5_000).toISOString()
    await clienteDoBanco().execute({
      sql: `INSERT INTO plot_runs (sessao_id, tipo, livro, capitulo, ciclo, alvo, teto, estado, reservado_ate, criado_em, atualizado_em)
            VALUES ('reserva-orfa-1', 'capitulo', ?, 'P02', 0, 0, 0, 'reservada', ?, ?, ?)`,
      args: [livro.id, vencida, vencida, vencida],
    })

    await reiniciarFakes(fakes, {
      'claude:escritor': [{ texto: TEXTO_P02 }],
      'claude:auditor factual': [{ json: parecerBase('P02', 'pass') }],
      'claude:auditor de voz': [{ json: parecerVozBase('P02', 'pass') }],
    })
    const ini = await post('/plot/capitulos', { livro: livro.id, capitulo: 'P02' })
    expect(ini.status).toBe(202)
    expect((await get('/plot/runs/reserva-orfa-1')).corpo.estado).toBe('expirada')
    await esperarRunEstado(ini.corpo.runId, 'esperando_autor')
    await conferirChamadas({ escritor: 1, 'auditor factual': 1, 'auditor de voz': 1 })
  })

  it('cancelamento de capítulo esperando o autor e cancelamento durante execução', async () => {
    const livro = await criarLivroNovo()
    await reiniciarFakes(fakes, {
      'claude:escritor': [{ texto: TEXTO_P02 }],
      'claude:auditor factual': [{ json: parecerBase('P02', 'pass') }],
      'claude:auditor de voz': [{ json: parecerVozBase('P02', 'pass') }],
    })
    const ini1 = await post('/plot/capitulos', { livro: livro.id, capitulo: 'P02' })
    await esperarRunEstado(ini1.corpo.runId, 'esperando_autor')

    const canc1 = await post(`/plot/runs/${ini1.corpo.runId}/cancelar`)
    expect(canc1).toMatchObject({ status: 200, corpo: { cancelada: true, estado: 'cancelado' } })
    expect((await post('/plot/decidir', { livro: livro.id, decisao: 'aceitar' })).status).toBe(400)
    await conferirChamadas({ escritor: 1, 'auditor factual': 1, 'auditor de voz': 1 })

    // Cancelamento de run em execução (cancelOn): escritor demora e cancela antes de chamar auditor.
    await reiniciarFakes(fakes, {
      'claude:escritor': [{ texto: TEXTO_P02, esperaMs: 1_500 }],
      'claude:auditor factual': [{ json: parecerBase('P02', 'pass') }],
      'claude:auditor de voz': [{ json: parecerVozBase('P02', 'pass') }],
    })
    const ini2 = await post('/plot/capitulos', { livro: livro.id, capitulo: 'P02' })
    await esperarChamadaCount('escritor', 1)
    const canc2 = await post(`/plot/runs/${ini2.corpo.runId}/cancelar`)
    expect(canc2).toMatchObject({ status: 200, corpo: { cancelada: true, estado: 'cancelado' } })
    await dormir(2_000)
    expect((await get(`/plot/runs/${ini2.corpo.runId}`)).corpo.estado).toBe('cancelado')
    await conferirChamadas({ escritor: 1 })
  })

  it('conferir plano com achado grave encerra em bloqueado sem chamar CLI e continuação antes do teto de steps funciona', async () => {
    // 1. Bloqueio no plano
    const lBloq = await criarLivroNovo()
    await rm(join(lBloq.pasta, 'planejamento/MAPA.md'))
    const rBloq = await post('/plot/capitulos', { livro: lBloq.id, capitulo: 'P02' })
    const fimBloq = await esperarRunEstado(rBloq.corpo.runId, 'concluido')
    expect(fimBloq.resultado).toMatchObject({
      decisao: 'bloqueado',
      bloqueios: ['Arquivo declarado não existe (plano): planejamento/MAPA.md'],
    })
    await conferirChamadas({})

    // 2. Continuação antes do teto de steps (tetoPassos reduzido para forçar step.sendEvent no meio)
    const lCont = await criarLivroNovo()
    await reiniciarFakes(fakes, {
      'claude:escritor': [{ texto: TEXTO_P02 }],
      'claude:auditor factual': [{ json: parecerBase('P02', 'pass') }],
      'claude:auditor de voz': [{ json: parecerVozBase('P02', 'pass') }],
    })
    const rCont = await post('/plot/capitulos', { livro: lCont.id, capitulo: 'P02' })
    await esperarRunEstado(rCont.corpo.runId, 'esperando_autor')
    // Agora testa continuação explícita com tetoPassos = 6 via evento em nova sessão reservada
    const lCont2 = await criarLivroNovo()
    await reiniciarFakes(fakes, {
      'claude:escritor': [{ texto: TEXTO_P02 }],
      'claude:auditor factual': [{ json: parecerBase('P02', 'pass') }],
      'claude:auditor de voz': [{ json: parecerVozBase('P02', 'pass') }],
    })
    const sessaoCont = 'sessao-cont-teto-6'
    const agora = new Date().toISOString()
    await clienteDoBanco().execute({
      sql: `INSERT INTO plot_runs (sessao_id, tipo, livro, capitulo, ciclo, alvo, teto, estado, payload, criado_em, atualizado_em)
            VALUES (?, 'capitulo', ?, 'P02', 0, 0, 0, 'reservada', ?, ?, ?)`,
      args: [sessaoCont, lCont2.id, JSON.stringify({ livro: lCont2.id, capitulo: 'P02', fase: 'inicio', avisos: [] }), agora, agora],
    })
    await enviarEvento('plot/capitulo.executar', {
      sessaoId: sessaoCont,
      livro: lCont2.id,
      capitulo: 'P02',
      origem: 'inicio',
      parte: 0,
      chaveSingleton: lCont2.id,
      tetoPassos: 6,
    })
    await esperarRunEstado(sessaoCont, 'esperando_autor')
    await conferirChamadas({ escritor: 1, 'auditor factual': 1, 'auditor de voz': 1 })
    const runsCont = await listarRuns()
    const detalhes = await Promise.all(runsCont.slice(0, 15).map((r) => obterRun(r.id)))
    expect(
      detalhes.some((d) => {
        const out = d?.output as { sessaoId?: string; continuacao?: boolean; parte?: number } | undefined
        return out?.sessaoId === sessaoCont && out?.continuacao === true && Number(out?.parte) > 0
      }),
    ).toBe(true)
  })

  it('livro sem .git bloqueia antes de chamar CLI; livro sem marcador de cena promove até o commit', async () => {
    // 1. Livro sem .git -> bloqueado sem chamar CLI
    const semGit = await criarLivroNovo()
    await rm(join(semGit.pasta, '.git'), { recursive: true })
    const rSemGit = await post('/plot/capitulos', { livro: semGit.id, capitulo: 'P02' })
    const fimSemGit = await esperarRunEstado(rSemGit.corpo.runId, 'concluido')
    expect(fimSemGit.resultado).toMatchObject({ decisao: 'bloqueado' })
    expect(String(fimSemGit.resultado.bloqueios?.[0])).toContain('não é um repositório git')
    await conferirChamadas({})

    // 2. Livro sem sceneIds (sem marcador de cena) e com P02 antigo descartável nos ecos
    const semMarc = await criarLivroNovo()
    const defPath = join(semMarc.pasta, 'livro.json')
    const def = JSON.parse(await readFile(defPath, 'utf-8')) as { chapters: Array<{ sceneIds?: string[] }> }
    for (const c of def.chapters) delete c.sceneIds
    await writeFile(defPath, JSON.stringify(def))
    const mapaPath = join(semMarc.pasta, 'planejamento/MAPA.md')
    const mapaAtual = await readFile(mapaPath, 'utf-8')
    await writeFile(mapaPath, mapaAtual.replace('S2A: Remi e Lior no cais, guindaste, lanterna e embarque.', 'Remi lembra o faroleiro e o ancoradouro.'))
    await writeFile(
      join(semMarc.pasta, 'manuscrito/P01.md'),
      [
        'Parágrafo 1 do primeiro capítulo, com algumas palavras para contar.',
        'Parágrafo 2 do primeiro capítulo: Remi conferiu o faroleiro e o ancoradouro antes do embarque.',
        'FINAL-DE-P01: a porta se fechou.',
      ].join('\n\n') + '\n',
    )
    // P01 aceito em continuidade.json para os ecos, e P02 antigo no disco que não pode voltar como eco.
    await writeFile(
      join(semMarc.pasta, 'continuidade.json'),
      JSON.stringify({
        versao: 1,
        capitulos: [{ chapterId: 'P01', order: 1, continuity: { summary: 'P01', facts: [], openThreads: [] } }],
      }),
    )
    await writeFile(join(semMarc.pasta, 'manuscrito/P02.md'), 'ANTIGO-P02: Remi revê o faroleiro e o ancoradouro.\n')
    semMarc.git('add', '-A')
    semMarc.git('commit', '-q', '-m', 'sem marcadores')

    await reiniciarFakes(fakes, {
      'claude:escritor': [{ texto: TEXTO_P02 }],
      'claude:auditor factual': [
        { json: { chapterId: 'P02', verdict: 'pass', findings: [], resolutions: [], continuity: { summary: 'resumo', facts: [], openThreads: [] } } },
      ],
      'claude:auditor de voz': [{ json: parecerVozBase('P02', 'pass') }],
    })
    const ini = await post('/plot/capitulos', { livro: semMarc.id, capitulo: 'P02' })
    await esperarRunEstado(ini.corpo.runId, 'esperando_autor')
    const chamadas = await lerChamadas(fakes)
    const chamadaEscritor = chamadas.find((c) => c.papel === 'escritor')!
    const promptEscritor = await readFile(join(chamadaEscritor.cwd!, 'dossie.md'), 'utf-8')
    expect(promptEscritor).toContain('# Ecos de capítulos anteriores')
    expect(promptEscritor).toContain('## Plano, trecho')
    expect(promptEscritor).not.toContain('ANTIGO-P02')
    expect(chamadas.find((c) => c.papel === 'auditor factual')!.usuario).toContain('o plano deste capítulo não declara cenas')

    expect((await post('/plot/decidir', { livro: semMarc.id, decisao: 'aceitar' })).status).toBe(202)
    const fim = await esperarRunEstado(ini.corpo.runId, 'concluido')
    expect(fim.resultado).toMatchObject({ decisao: 'aceitar', arquivo: 'manuscrito/P02.md' })
    await conferirChamadas({ escritor: 1, 'auditor factual': 1, 'auditor de voz': 1 })
  })

  it('desligar e religar app + inngest (SIGTERM e SIGKILL) com capítulo esperando o autor e decidir depois', async () => {
    const livro = await criarLivroNovo()
    await reiniciarFakes(fakes, {
      'claude:escritor': [{ texto: TEXTO_P02 }],
      'claude:auditor factual': [{ json: parecerBase('P02', 'pass') }],
      'claude:auditor de voz': [{ json: parecerVozBase('P02', 'pass') }],
    })
    const ini = await post('/plot/capitulos', { livro: livro.id, capitulo: 'P02' })
    await esperarRunEstado(ini.corpo.runId, 'esperando_autor')
    await conferirChamadas({ escritor: 1, 'auditor factual': 1, 'auditor de voz': 1 })

    // Derruba app (SIGTERM) e inngest (SIGKILL) enquanto espera o autor.
    await parar(app, 'SIGTERM')
    await parar(servidor, 'SIGKILL')
    await subirInngest()
    await subirApp()

    const aposReinicio = await get(`/plot/runs/${ini.corpo.runId}`)
    expect(aposReinicio.status).toBe(200)
    expect(aposReinicio.corpo.estado).toBe('esperando_autor')

    const dec = await post('/plot/decidir', { livro: livro.id, decisao: 'aceitar' })
    expect(dec.status).toBe(202)
    const fim = await esperarRunEstado(ini.corpo.runId, 'concluido')
    expect(fim.resultado).toMatchObject({ decisao: 'aceitar', arquivo: 'manuscrito/P02.md' })
    expect(livro.git('log', '-1', '--format=%s').trim()).toBe('Aceita o capítulo P02: Titulo P02')
    await conferirChamadas({ escritor: 1, 'auditor factual': 1, 'auditor de voz': 1 })
  }, 60_000)

  it('singleton por livro (skip) como segunda guarda impede duas execuções diretas simultâneas', async () => {
    const livro = await criarLivroNovo()
    await reiniciarFakes(fakes, {
      'claude:escritor': [{ texto: TEXTO_P02, esperaMs: 1_200 }],
      'claude:auditor factual': [{ json: parecerBase('P02', 'pass') }],
      'claude:auditor de voz': [{ json: parecerVozBase('P02', 'pass') }],
    })
    const sessao1 = 'singleton-s1'
    const sessao2 = 'singleton-s2'
    const agora = new Date().toISOString()
    // sessao1 entra como 'capitulo'; sessao2 entra como 'sonda' reservada no mesmo livro para não colidir
    // em idx_plot_runs_ativo: se o singleton não a barrasse, reivindicarExecucao a reivindicaria e geraria run no Inngest.
    await clienteDoBanco().execute({
      sql: `INSERT INTO plot_runs (sessao_id, tipo, livro, capitulo, ciclo, alvo, teto, estado, payload, criado_em, atualizado_em)
            VALUES (?, 'capitulo', ?, 'P02', 0, 0, 0, 'reservada', ?, ?, ?)`,
      args: [sessao1, livro.id, JSON.stringify({ livro: livro.id, capitulo: 'P02', fase: 'inicio', avisos: [] }), agora, agora],
    })
    await clienteDoBanco().execute({
      sql: `INSERT INTO plot_runs (sessao_id, tipo, livro, capitulo, ciclo, alvo, teto, estado, payload, criado_em, atualizado_em)
            VALUES (?, 'sonda', ?, 'P01', 0, 0, 0, 'reservada', ?, ?, ?)`,
      args: [sessao2, livro.id, JSON.stringify({ livro: livro.id, capitulo: 'P01', fase: 'inicio', avisos: [] }), agora, agora],
    })
    await enviarEvento('plot/capitulo.executar', { sessaoId: sessao1, livro: livro.id, capitulo: 'P02', origem: 'inicio', parte: 0 })
    await esperarChamadaCount('escritor', 1)
    const env2 = await enviarEvento('plot/capitulo.executar', { sessaoId: sessao2, livro: livro.id, capitulo: 'P01', origem: 'inicio', parte: 0 })
    const eventId2 = idDoEvento(env2)
    await esperarRunEstado(sessao1, 'esperando_autor')
    await dormir(500)
    const runs2 = await runsDoEvento(eventId2)
    expect(runs2.filter((r) => r.status !== 'SKIPPED')).toHaveLength(0)
    expect((await get(`/plot/runs/${sessao2}`)).corpo.estado).toBe('reservada')
    await conferirChamadas({ escritor: 1, 'auditor factual': 1, 'auditor de voz': 1 })
  })

  it('B: esperando_autor -> cancelar -> retomar volta a esperando_autor e /plot/decidir aceita sem repagar', async () => {
    const livro = await criarLivroNovo()
    await reiniciarFakes(fakes, {
      'claude:escritor': [{ texto: TEXTO_P02 }],
      'claude:auditor factual': [{ json: parecerBase('P02', 'pass') }],
      'claude:auditor de voz': [{ json: parecerVozBase('P02', 'pass') }],
    })
    const ini = await post('/plot/capitulos', { livro: livro.id, capitulo: 'P02' })
    expect(ini.status).toBe(202)
    await esperarRunEstado(ini.corpo.runId, 'esperando_autor')
    await conferirChamadas({ escritor: 1, 'auditor factual': 1, 'auditor de voz': 1 })

    const canc = await post(`/plot/runs/${ini.corpo.runId}/cancelar`)
    expect(canc).toMatchObject({ status: 200, corpo: { cancelada: true, estado: 'cancelado' } })

    const ret = await post(`/plot/runs/${ini.corpo.runId}/retomar`)
    expect(ret.status).toBe(202)
    const voltou = await esperarRunEstado(ini.corpo.runId, 'esperando_autor', 15_000)
    expect(voltou.espera).toMatchObject({ capitulo: 'P02', veredito: 'pass' })

    const dec = await post('/plot/decidir', { livro: livro.id, decisao: 'aceitar' })
    expect(dec.status).toBe(202)
    const fim = await esperarRunEstado(ini.corpo.runId, 'concluido')
    expect(fim.resultado).toMatchObject({ decisao: 'aceitar', arquivo: 'manuscrito/P02.md' })
    await conferirChamadas({ escritor: 1, 'auditor factual': 1, 'auditor de voz': 1 })
  })

  it('B: retomar run cancelada com payload.fase concluido restaura estado final e não trava o livro', async () => {
    const livro = await criarLivroNovo()
    await reiniciarFakes(fakes, {
      'claude:escritor': [{ texto: TEXTO_P02 }],
      'claude:auditor factual': [{ json: parecerBase('P02', 'pass') }],
      'claude:auditor de voz': [{ json: parecerVozBase('P02', 'pass') }],
    })
    const ini = await post('/plot/capitulos', { livro: livro.id, capitulo: 'P02' })
    await esperarRunEstado(ini.corpo.runId, 'esperando_autor')
    await post('/plot/decidir', { livro: livro.id, decisao: 'descartar' })
    await esperarRunEstado(ini.corpo.runId, 'descartado')

    // Simula run que já gravou payload.fase = 'concluido' mas ficou marcada como cancelada e é retomada.
    await clienteDoBanco().execute({
      sql: `UPDATE plot_runs SET estado = 'cancelado' WHERE sessao_id = ?`,
      args: [ini.corpo.runId],
    })
    const ret = await post(`/plot/runs/${ini.corpo.runId}/retomar`)
    expect(ret.status).toBe(202)
    const final = await esperarRunEstado(ini.corpo.runId, 'descartado', 15_000)
    expect(final.resultado).toMatchObject({ decisao: 'descartar' })

    // Livro não pode estar travado em em_execucao: novo início no mesmo livro deve ser aceito (202).
    const novo = await post('/plot/capitulos', { livro: livro.id, capitulo: 'P01' })
    expect(novo.status).toBe(202)
    await post(`/plot/runs/${novo.corpo.runId}/cancelar`)
    await esperarRunEstado(novo.corpo.runId, 'cancelado')
    await conferirChamadas({ escritor: 1, 'auditor factual': 1, 'auditor de voz': 1 })
  })

  it('validação literária no fluxo: citação falsa no parecer provoca um reenvio com contagem exata', async () => {
    const livro = await criarLivroNovo()
    const parecerComCitacaoFalsa = parecerBase('P02', 'revise', [
      achado('F-01', 'frase totalmente inventada que nao existe no capitulo'),
    ])
    await reiniciarFakes(fakes, {
      'claude:escritor': [{ texto: TEXTO_P02 }],
      'claude:auditor factual': [{ json: parecerComCitacaoFalsa }, { json: parecerBase('P02', 'pass') }],
      'claude:auditor de voz': [{ json: parecerVozBase('P02', 'pass') }],
    })
    const ini = await post('/plot/capitulos', { livro: livro.id, capitulo: 'P02' })
    expect(ini.status).toBe(202)
    const espera = await esperarRunEstado(ini.corpo.runId, 'esperando_autor')
    expect(espera.espera).toMatchObject({ capitulo: 'P02', veredito: 'pass' })
    await conferirChamadas({ escritor: 1, 'auditor factual': 2, 'auditor de voz': 1 })

    const chamadasAuditor = (await lerChamadas(fakes)).filter((c) => c.papel === 'auditor factual')
    expect(chamadasAuditor[1]!.usuario).toContain('# Erro na resposta anterior')
    expect(chamadasAuditor[1]!.usuario).toContain('não está no capítulo')

    const recs = await clienteDoBanco().execute({
      sql: 'SELECT efeito, valido FROM plot_recibos WHERE run = ? ORDER BY rowid',
      args: [ini.corpo.runId],
    })
    expect(recs.rows.map((r) => `${r.efeito}:${r.valido}`)).toEqual(['escrever:1', 'auditar-factual:0', 'auditar-factual:reenvio:1', 'auditar-voz:1'])
  })
})
