// Testes das correções da auditoria (A1, A2, A3, A4) para capítulo e revisão de ato.
import { fileURLToPath } from 'node:url'
import { execFileSync, spawn, type ChildProcess } from 'node:child_process'
import { mkdir, open, readFile, rm, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { setTimeout as dormir } from 'node:timers/promises'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { clienteDoBanco } from '../../src/banco'
import { pastaDeDados } from '../../src/config'
import { prepararTabelaDecisoes } from '../../src/inngest/espera-decisao'
import { criarFuncaoCapitulo } from '../../src/inngest/capitulo'
import { criarFuncaoRevisaoDeAto } from '../../src/inngest/revisao-de-ato'
import { cancelarRunLocal, ExecucaoInterrompidaError, registrarDecisaoDoAutor, reservarRun } from '../../src/inngest/runs'
import { gerarTextoDoPapel, PAPEIS } from '../../src/livro/chamada'
import { promover } from '../../src/livro/livro'
import { enviarEvento, idDoEvento, obterRun, runsDoEvento } from './api-local'
import { exigirAmbienteDeTesteLimpo } from './guarda-integracao'
import { instalarClisFalsas } from '../helpers/fake'
import { TEXTO_P02 } from '../helpers/livro'
import { pastaTemp } from '../helpers/tmp'
import { secaoDimensoes } from '../helpers/dimensoes'
import { contar, esperarConexaoInngest, lerChamadas, reiniciarFakes } from './helpers'

const RAIZ = fileURLToPath(new URL('../../', import.meta.url))
const CLI = join(RAIZ, 'node_modules/.bin/inngest-cli')
const CHAVE = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef'
const APP = 'http://127.0.0.1:4112'
const ATOS = [{ id: 'ato1', titulo: 'Chegada', ultimoCapitulo: 'P01' }]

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

function ambienteApp(ttlMs = '30000') {
  return {
    PATH: join(fakes, 'bin') + ':/usr/bin:/bin',
    HOME: process.env.HOME ?? '',
    PLOT_DADOS_DIR: dados,
    PLOT_LIVROS_DIR: livros,
    PLOT_RESERVA_TTL_MS: ttlMs,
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

async function subirApp(ttlMs = '30000'): Promise<void> {
  app = spawn(process.execPath, ['dist/main.js'], {
    cwd: RAIZ,
    env: ambienteApp(ttlMs),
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

async function criarLivroNovo() {
  seqLivro++
  const id = `livro-aud-${seqLivro}`
  const pasta = join(livros, id)
  const escrever = async (relativo: string, texto: string) => {
    await mkdir(dirname(join(pasta, relativo)), { recursive: true })
    await writeFile(join(pasta, relativo), texto)
  }
  const caps = [
    { id: 'P01', order: 1, pov: 'Remi' },
    { id: 'P02', order: 2, pov: 'Remi' },
  ]
  const defs = caps.map((c) => ({
    id: c.id,
    order: c.order,
    title: `Titulo ${c.id}`,
    pov: c.pov,
    wordRange: { min: 40, max: 400 },
    sceneIds: [`S${c.order}A`, `S${c.order}B`],
    plan: [
      { path: 'planejamento/CONCEPCAO.md' },
      { path: 'planejamento/MAPA.md', section: `### Capítulo 0${c.order} (${c.id})` },
    ],
    voiceRefs: [{ path: 'VOZ.md' }],
    outputPath: `manuscrito/${c.id}.md`,
  }))
  await escrever('livro.json', JSON.stringify({ language: 'en-US', chapters: defs, atos: ATOS }))
  await escrever('VOZ.md', '# Voice\n\nVOZ-DO-TESTE: frases curtas, primeira pessoa.\n')
  await escrever(
    'CANON.md',
    '# Canon\n\nCANON-DO-TESTE: o cais fica na doca nove.\n\n## Personagens\n\n| Personagem | Fatos |\n|---|---|\n| **Remi** | Piloto do cais. |\n| **Lior** | Despachante do turno. |\n',
  )
  await escrever('planejamento/CONCEPCAO.md', '# Concepção\n\nCONCEPCAO-DO-TESTE.\n')
  const mapaSecoes = caps
    .map(
      (c) =>
        `### Capítulo 0${c.order} (${c.id})\n\nS${c.order}A: Remi e Lior no cais, guindaste, lanterna e embarque.\n\nS${c.order}B: PLANO-DE-${c.id}.\n\n#### Detalhe de ${c.id}\n\nDETALHE-DE-${c.id}.`,
    )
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

const parecerPass = {
  chapterId: 'P02',
  verdict: 'pass',
  findings: [],
  resolutions: [],
  sceneCoverage: [
    { id: 'S2A', covered: true },
    { id: 'S2B', covered: true },
  ],
  continuity: { summary: 'resumo', facts: [], openThreads: [] },
}

const PARECER_ATO = `## Veredito

O ato se sustenta.

## Macro

### Arco

Remi chega.

${secaoDimensoes('Remi conferiu o guindaste e a lanterna do cais')}
## Micro

### P01

- **Capítulo:** P01
- **Trecho:** "Remi conferiu o guindaste e a lanterna do cais"
- **Problema:** o gesto volta.
- **Sugestão:** variar.
`

beforeAll(async () => {
  await exigirAmbienteDeTesteLimpo()
  raiz = await pastaTemp('inngest-aud')
  fakes = join(raiz, 'fakes')
  dados = join(raiz, 'dados')
  livros = join(raiz, 'livros')
  sqlite = join(raiz, 'inngest-sqlite')
  logs = join(raiz, 'logs')
  process.env.PLOT_DADOS_DIR = dados
  process.env.PLOT_LIVROS_DIR = livros
  process.env.PATH = join(fakes, 'bin') + ':/usr/bin:/bin'
  if (pastaDeDados() !== dados) throw new Error(`isolamento quebrado: ${pastaDeDados()}`)
  await Promise.all([mkdir(fakes), mkdir(livros), mkdir(logs)])
  await instalarClisFalsas(fakes, {})
  const build = spawn(process.execPath, ['scripts/build-inngest.mjs'], { cwd: RAIZ, stdio: 'inherit' })
  const code = await new Promise<number | null>((resolve) => build.once('exit', resolve))
  if (code !== 0) throw new Error(`build falhou: ${code}`)
  await subirInngest()
}, 90_000)

afterAll(async () => {
  await parar(app)
  await parar(servidor)
  delete process.env.PLOT_DADOS_DIR
  delete process.env.PLOT_LIVROS_DIR
}, 30_000)

describe('Auditoria A1 (PLOT_RESERVA_TTL_MS=1000)', () => {
  beforeAll(async () => {
    await subirApp('1000')
  }, 30_000)

  afterAll(async () => {
    await parar(app)
  }, 15_000)

  beforeEach(async () => {
    await reiniciarFakes(fakes, {})
    await clienteDoBanco().execute('DELETE FROM plot_indisponibilidade').catch(() => undefined)
  })

  it('A1 (capítulo): reserva aceita na fila global > TTL não expira com GET /plot/runs e conclui até esperando_autor', async () => {
    const livroA = await criarLivroNovo()
    const livroB = await criarLivroNovo()
    await reiniciarFakes(fakes, {
      'claude:escritor': [{ texto: TEXTO_P02, esperaMs: 2_500 }, { texto: TEXTO_P02 }],
      'claude:auditor factual': [{ json: parecerPass }, { json: parecerPass }],
      'claude:auditor de voz': [{ json: { chapterId: 'P02', verdict: 'pass', findings: [], resolutions: [] } }, { json: { chapterId: 'P02', verdict: 'pass', findings: [], resolutions: [] } }],
    })

    const resA = await post('/plot/capitulos', { livro: livroA.id, capitulo: 'P02' })
    expect(resA.status).toBe(202)
    await esperarChamadaCount('escritor', 1)

    const resB = await post('/plot/capitulos', { livro: livroB.id, capitulo: 'P02' })
    expect(resB.status).toBe(202)

    await dormir(1_300)
    const lista = await get(`/plot/runs?livro=${livroB.id}`)
    expect(lista.status).toBe(200)
    expect(lista.corpo.runs[0]?.estado).not.toBe('expirada')
    const detalheB = await get(`/plot/runs/${resB.corpo.runId}`)
    expect(detalheB.corpo.estado).not.toBe('expirada')

    await Promise.all([
      esperarRunEstado(resA.corpo.runId, 'esperando_autor'),
      esperarRunEstado(resB.corpo.runId, 'esperando_autor'),
    ])
    await conferirChamadas({ escritor: 2, 'auditor factual': 2, 'auditor de voz': 2 })
  })

  it('A1 (revisão de ato): revisão na fila atrás de capítulo de outro livro > TTL não expira e conclui', async () => {
    const livroA = await criarLivroNovo()
    const livroB = await criarLivroNovo()
    await reiniciarFakes(fakes, {
      'claude:escritor': [{ texto: TEXTO_P02, esperaMs: 2_500 }],
      'claude:auditor factual': [{ json: parecerPass }],
      'claude:auditor de voz': [{ json: { chapterId: 'P02', verdict: 'pass', findings: [], resolutions: [] } }],
      'claude:revisor de ato': [{ texto: PARECER_ATO }],
    })

    const capA = await post('/plot/capitulos', { livro: livroA.id, capitulo: 'P02' })
    expect(capA.status).toBe(202)
    await esperarChamadaCount('escritor', 1)

    const revB = await post('/plot/revisoes-de-ato', { livro: livroB.id, ato: 'ato1' })
    expect(revB.status).toBe(202)

    await dormir(1_300)
    const lista = await get(`/plot/runs?livro=${livroB.id}`)
    expect(lista.status).toBe(200)
    expect(lista.corpo.runs[0]?.estado).not.toBe('expirada')

    await Promise.all([
      esperarRunEstado(capA.corpo.runId, 'esperando_autor'),
      esperarRunEstado(revB.corpo.sessaoId, 'concluido'),
    ])
    await conferirChamadas({ escritor: 1, 'auditor factual': 1, 'auditor de voz': 1, 'revisor de ato': 1 })
  })

  it('A1 (retomada de expirada): retomar run expirada aproveita recibos válidos da mesma sessaoId (capítulo e revisão de ato)', async () => {
    const livroCap = await criarLivroNovo()
    await reiniciarFakes(fakes, {
      'claude:escritor': [{ texto: TEXTO_P02 }],
      'claude:auditor factual': [{ tipo: 'erro' }, { json: parecerPass }],
      'claude:auditor de voz': [{ json: { chapterId: 'P02', verdict: 'pass', findings: [], resolutions: [] } }],
    })
    const iniCap = await post('/plot/capitulos', { livro: livroCap.id, capitulo: 'P02' })
    await esperarRunEstado(iniCap.corpo.runId, 'falhou')
    await conferirChamadas({ escritor: 1, 'auditor factual': 1 })

    await clienteDoBanco().execute({
      sql: `UPDATE plot_runs SET estado = 'expirada' WHERE sessao_id = ?`,
      args: [iniCap.corpo.runId],
    })
    const retCap = await post(`/plot/runs/${iniCap.corpo.runId}/retomar`)
    expect(retCap.status).toBe(202)
    await esperarRunEstado(iniCap.corpo.runId, 'esperando_autor')
    await conferirChamadas({ escritor: 1, 'auditor factual': 2, 'auditor de voz': 1 })

    const livroRev = await criarLivroNovo()
    await mkdir(join(livroRev.pasta, 'pareceres/atos/ato1.md'), { recursive: true })
    await reiniciarFakes(fakes, { 'claude:revisor de ato': [{ texto: PARECER_ATO }] })
    const iniRev = await post('/plot/revisoes-de-ato', { livro: livroRev.id, ato: 'ato1' })
    await esperarRunEstado(iniRev.corpo.sessaoId, 'falhou')
    await conferirChamadas({ 'revisor de ato': 1 })

    await rm(join(livroRev.pasta, 'pareceres/atos/ato1.md'), { recursive: true, force: true })
    await clienteDoBanco().execute({
      sql: `UPDATE plot_runs SET estado = 'expirada' WHERE sessao_id = ?`,
      args: [iniRev.corpo.sessaoId],
    })
    const retRev = await post(`/plot/runs/${iniRev.corpo.sessaoId}/retomar`)
    expect(retRev.status).toBe(202)
    await esperarRunEstado(iniRev.corpo.sessaoId, 'concluido')
    await conferirChamadas({ 'revisor de ato': 1 })
  })
})

describe('Auditoria A2, A3 e A4 (TTL padrão 30s)', () => {
  beforeAll(async () => {
    await subirApp('30000')
  }, 30_000)

  afterAll(async () => {
    await parar(app)
  }, 15_000)

  beforeEach(async () => {
    await reiniciarFakes(fakes, {})
    await clienteDoBanco().execute('DELETE FROM plot_indisponibilidade').catch(() => undefined)
  })

  it('A2: singleton por livro com sessao2 inserida em plot_runs de forma que só o singleton possa barrá-la', async () => {
    const livro = await criarLivroNovo()
    await reiniciarFakes(fakes, {
      'claude:escritor': [{ texto: TEXTO_P02, esperaMs: 1_200 }],
      'claude:auditor factual': [{ json: parecerPass }],
      'claude:auditor de voz': [{ json: { chapterId: 'P02', verdict: 'pass', findings: [], resolutions: [] } }],
    })
    const sessao1 = 'aud-singleton-s1'
    const sessao2 = 'aud-singleton-s2'
    const agora = new Date().toISOString()
    // sessao1 entra como 'capitulo' para passar em exigirDonaAtiva; sessao2 entra como 'sonda' reservada no mesmo
    // livro para não colidir em idx_plot_runs_ativo: se o singleton não a barrasse, reivindicarExecucao a colocaria
    // em 'em_execucao' e o evento criaria uma run no Inngest.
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
    await dormir(600)

    const runs2 = await runsDoEvento(eventId2)
    expect(runs2.filter((r) => r.status !== 'SKIPPED')).toHaveLength(0)
    expect((await get(`/plot/runs/${sessao2}`)).corpo.estado).toBe('reservada')
    await conferirChamadas({ escritor: 1, 'auditor factual': 1, 'auditor de voz': 1 })
  })

  it('A3 (capítulo): cancelar R1 durante escritor lento aborta CLI, não trava fila de R2 e não sobrescreve rodada-00.md', async () => {
    const livro = await criarLivroNovo()
    const textoR1 = `${TEXTO_P02}\n\nMARCADOR-ANTIGO-R1`
    const textoR2 = `${TEXTO_P02}\n\nMARCADOR-NOVO-R2`
    await reiniciarFakes(fakes, {
      'claude:escritor': [
        { texto: textoR1, esperaMs: 4_000 },
        { texto: textoR2 },
      ],
      'claude:auditor factual': [{ json: parecerPass }],
      'claude:auditor de voz': [{ json: { chapterId: 'P02', verdict: 'pass', findings: [], resolutions: [] } }],
    })

    const r1 = await post('/plot/capitulos', { livro: livro.id, capitulo: 'P02' })
    expect(r1.status).toBe(202)
    await esperarChamadaCount('escritor', 1)

    const canc = await post(`/plot/runs/${r1.corpo.runId}/cancelar`)
    expect(canc.status).toBe(200)

    const tInicioR2 = Date.now()
    const r2 = await post('/plot/capitulos', { livro: livro.id, capitulo: 'P02' })
    expect(r2.status).toBe(202)

    await esperarRunEstado(r2.corpo.runId, 'esperando_autor')
    const duracaoR2 = Date.now() - tInicioR2
    await dormir(2_000)

    const rascunho = await readFile(join(livro.pasta, 'rascunhos/P02/rodada-00.md'), 'utf-8')
    expect(rascunho).toContain('MARCADOR-NOVO-R2')
    expect(rascunho).not.toContain('MARCADOR-ANTIGO-R1')
    expect(duracaoR2).toBeLessThan(2_500)
    await conferirChamadas({ escritor: 2, 'auditor factual': 1, 'auditor de voz': 1 })
  }, 60_000)

  it('A3 (revisão de ato): cancelar R1 durante revisão lenta aborta CLI, não trava R2 e não sobrescreve pareceres/atos/<ato>.md', async () => {
    const livro = await criarLivroNovo()
    const parecerR1 = `${PARECER_ATO}\n<!-- ANTIGO-R1 -->\n`
    const parecerR2 = `${PARECER_ATO}\n<!-- NOVO-R2 -->\n`
    await reiniciarFakes(fakes, {
      'claude:revisor de ato': [
        { texto: parecerR1, esperaMs: 4_000 },
        { texto: parecerR2 },
      ],
    })

    const r1 = await post('/plot/revisoes-de-ato', { livro: livro.id, ato: 'ato1' })
    expect(r1.status).toBe(202)
    await esperarChamadaCount('revisor de ato', 1)

    const canc = await post(`/plot/runs/${r1.corpo.sessaoId}/cancelar`)
    expect(canc.status).toBe(200)

    const tInicioR2 = Date.now()
    const r2 = await post('/plot/revisoes-de-ato', { livro: livro.id, ato: 'ato1' })
    expect(r2.status).toBe(202)

    await esperarRunEstado(r2.corpo.sessaoId, 'concluido')
    const duracaoR2 = Date.now() - tInicioR2
    await dormir(2_000)

    const gravado = await readFile(join(livro.pasta, 'pareceres/atos/ato1.md'), 'utf-8')
    expect(gravado).toContain('NOVO-R2')
    expect(gravado).not.toContain('ANTIGO-R1')
    expect(duracaoR2).toBeLessThan(2_500)
    await conferirChamadas({ 'revisor de ato': 2 })
  })

  it('A4 (cancelamento no Inngest e log de erro): capítulo e revisão de ato ficam CANCELLED no Inngest e falha na API é registrada no log', async () => {
    // 1. Capítulo cancelado vira CANCELLED no Inngest.
    const livroCap = await criarLivroNovo()
    await reiniciarFakes(fakes, {
      'claude:escritor': [{ texto: TEXTO_P02, esperaMs: 3_000 }],
      'claude:auditor factual': [{ json: parecerPass }],
      'claude:auditor de voz': [{ json: { chapterId: 'P02', verdict: 'pass', findings: [], resolutions: [] } }],
    })
    const iniCap = await post('/plot/capitulos', { livro: livroCap.id, capitulo: 'P02' })
    await esperarChamadaCount('escritor', 1)
    const inngestRunIdCap = String((await get(`/plot/runs/${iniCap.corpo.runId}`)).corpo.inngestRunId)
    expect(inngestRunIdCap).toBeTruthy()
    expect((await post(`/plot/runs/${iniCap.corpo.runId}/cancelar`)).status).toBe(200)

    let statusCap = ''
    for (let i = 0; i < 40; i++) {
      statusCap = (await obterRun(inngestRunIdCap))?.status ?? ''
      if (statusCap === 'CANCELLED') break
      await dormir(150)
    }
    expect(statusCap).toBe('CANCELLED')

    // 2. Revisão de ato cancelada vira CANCELLED no Inngest.
    const livroRev = await criarLivroNovo()
    await reiniciarFakes(fakes, {
      'claude:revisor de ato': [{ texto: PARECER_ATO, esperaMs: 3_000 }],
    })
    const iniRev = await post('/plot/revisoes-de-ato', { livro: livroRev.id, ato: 'ato1' })
    await esperarChamadaCount('revisor de ato', 1)
    const inngestRunIdRev = String((await get(`/plot/runs/${iniRev.corpo.sessaoId}`)).corpo.inngestRunId)
    expect(inngestRunIdRev).toBeTruthy()
    expect((await post(`/plot/runs/${iniRev.corpo.sessaoId}/cancelar`)).status).toBe(200)

    let statusRev = ''
    for (let i = 0; i < 40; i++) {
      statusRev = (await obterRun(inngestRunIdRev))?.status ?? ''
      if (statusRev === 'CANCELLED') break
      await dormir(150)
    }
    expect(statusRev).toBe('CANCELLED')

    // 3. Erro da API do Inngest ao cancelar não é engolido em silêncio (vai para o log).
    const agora = new Date().toISOString()
    const idInvalidoInngest = '01J00000000000000000000000'
    await clienteDoBanco().execute({
      sql: `INSERT INTO plot_runs (sessao_id, tipo, livro, capitulo, ciclo, alvo, teto, estado, inngest_run_id, criado_em, atualizado_em)
            VALUES ('canc-erro-api', 'capitulo', ?, 'P02', 0, 0, 0, 'em_execucao', ?, ?, ?)`,
      args: [livroCap.id, idInvalidoInngest, agora, agora],
    })
    const respErro = await post('/plot/runs/canc-erro-api/cancelar')
    expect(respErro.status).toBe(200)
    await dormir(200)
    const logApp = await readFile(join(logs, 'app.log'), 'utf-8')
    expect(logApp).toContain(idInvalidoInngest)
    expect(logApp).toContain('404')
  })

  it('A4 (timeout após fila): espera na fila global não consome o AbortSignal.timeout da chamada', async () => {
    await reiniciarFakes(fakes, {
      'claude:escritor': [
        { texto: 'primeira-chamada', esperaMs: 800 },
        { texto: 'segunda-chamada', esperaMs: 300 },
      ],
    })
    const timeoutOriginal = PAPEIS.escritor.timeoutMs
    PAPEIS.escritor.timeoutMs = 1_000
    try {
      const [a, b] = await Promise.all([
        gerarTextoDoPapel('escritor', 'prompt 1').catch((e: Error) => e),
        gerarTextoDoPapel('escritor', 'prompt 2').catch((e: Error) => e),
      ])
      expect(a).toBe('primeira-chamada')
      expect(b).toBe('segunda-chamada')
    } finally {
      PAPEIS.escritor.timeoutMs = timeoutOriginal
    }
  })

  it('A4 (promover idempotente): retomar após commit sem marcarConcluido mantém o mesmo commit sem duplicar', async () => {
    const livro = await criarLivroNovo()
    await reiniciarFakes(fakes, {
      'claude:escritor': [{ texto: TEXTO_P02 }],
      'claude:auditor factual': [{ json: parecerPass }],
      'claude:auditor de voz': [{ json: { chapterId: 'P02', verdict: 'pass', findings: [], resolutions: [] } }],
    })
    const ini = await post('/plot/capitulos', { livro: livro.id, capitulo: 'P02' })
    await esperarRunEstado(ini.corpo.runId, 'esperando_autor')

    await prepararTabelaDecisoes()
    await clienteDoBanco().execute({
      sql: `INSERT OR REPLACE INTO plot_decisoes (sessao_id, ciclo, decisao, nota, criado_em) VALUES (?, 0, 'aceitar', NULL, ?)`,
      args: [ini.corpo.runId, new Date().toISOString()],
    })
    const row = await clienteDoBanco().execute({
      sql: `SELECT payload FROM plot_runs WHERE sessao_id = ?`,
      args: [ini.corpo.runId],
    })
    const payloadAtual = JSON.parse(String(row.rows[0]!.payload)) as Record<string, any>
    const carta = payloadAtual.carta as { texto: string; parecer: { continuity: any }; arquivos: string[] }
    // O registrador não tem roteiro aqui: o aceite da run grava a continuidade do auditor com `registradoPor: 'auditor'`,
    // e a promoção "de antes da queda" precisa ser a mesma para a retomada não criar commit.
    const promovido = await promover(livro.id, 'P02', carta.texto, carta.parecer.continuity, carta.arquivos, 'auditor')
    const commitsAntes = livro.git('rev-list', '--count', 'HEAD').trim()

    payloadAtual.fase = 'decisao'
    await clienteDoBanco().execute({
      sql: `UPDATE plot_runs SET estado = 'falhou', payload = ? WHERE sessao_id = ?`,
      args: [JSON.stringify(payloadAtual), ini.corpo.runId],
    })

    const ret = await post(`/plot/runs/${ini.corpo.runId}/retomar`)
    expect(ret.status).toBe(202)
    const fim = await esperarRunEstado(ini.corpo.runId, 'concluido')
    expect(fim.resultado).toMatchObject({ decisao: 'aceitar', commit: promovido.commit, arquivo: 'manuscrito/P02.md' })
    expect(livro.git('rev-list', '--count', 'HEAD').trim()).toBe(commitsAntes)
  })

  it('A3 (guarda antes de escrever): cancelar após step pago e antes da escrita impede todas as 6 escritas no livro', async () => {
    const handler = criarFuncaoCapitulo({ createFunction: (_cfg: unknown, fn: any) => fn }) as (ctx: any) => Promise<any>
    const handlerRev = criarFuncaoRevisaoDeAto({ createFunction: (_cfg: unknown, fn: any) => fn }) as (ctx: any) => Promise<any>

    // 1. Cancelamento antes de gravar-rascunho-0
    const livro1 = await criarLivroNovo()
    await reiniciarFakes(fakes, { 'claude:escritor': [{ texto: TEXTO_P02 }] })
    const res1 = await reservarRun({ tipo: 'capitulo', livro: livro1.id, capitulo: 'P02' })
    await expect(
      handler({
        event: { data: { sessaoId: res1.sessaoId, livro: livro1.id, capitulo: 'P02', origem: 'inicio', parte: 0 } },
        runId: 'run-a3-1',
        step: {
          run: async (id: string, fn: () => Promise<any>) => {
            if (id === 'gravar-rascunho-0') await cancelarRunLocal(res1.sessaoId)
            return fn()
          },
          sendEvent: async () => ({}),
        },
      }),
    ).rejects.toBeInstanceOf(ExecucaoInterrompidaError)
    await expect(readFile(join(livro1.pasta, 'rascunhos/P02/rodada-00.md'), 'utf-8')).rejects.toMatchObject({ code: 'ENOENT' })

    // 2. Cancelamento antes de gravar-intimidade
    const livro2 = await criarLivroNovo()
    const livro2Json = JSON.parse(await readFile(join(livro2.pasta, 'livro.json'), 'utf-8')) as { chapters: Array<Record<string, unknown>> }
    livro2Json.chapters[1]!.intimate = true
    await writeFile(join(livro2.pasta, 'livro.json'), JSON.stringify(livro2Json))
    await reiniciarFakes(fakes, {
      'claude:escritor': [{ texto: TEXTO_P02 }],
      'claude:intimidade': [{ texto: `${TEXTO_P02}\n\nCena íntima desenvolvida.` }],
    })
    const res2 = await reservarRun({ tipo: 'capitulo', livro: livro2.id, capitulo: 'P02' })
    await expect(
      handler({
        event: { data: { sessaoId: res2.sessaoId, livro: livro2.id, capitulo: 'P02', origem: 'inicio', parte: 0 } },
        runId: 'run-a3-2',
        step: {
          run: async (id: string, fn: () => Promise<any>) => {
            if (id === 'gravar-intimidade') await cancelarRunLocal(res2.sessaoId)
            return fn()
          },
          sendEvent: async () => ({}),
        },
      }),
    ).rejects.toBeInstanceOf(ExecucaoInterrompidaError)
    await expect(readFile(join(livro2.pasta, 'rascunhos/P02/intimidade.md'), 'utf-8')).rejects.toMatchObject({ code: 'ENOENT' })

    // 3. Cancelamento antes de gravar-parecer-auditar-r1
    const livro3 = await criarLivroNovo()
    await reiniciarFakes(fakes, {
      'claude:escritor': [{ texto: TEXTO_P02 }],
      'claude:auditor factual': [{ json: parecerPass }],
      'claude:auditor de voz': [{ json: { chapterId: 'P02', verdict: 'pass', findings: [], resolutions: [] } }],
    })
    const res3 = await reservarRun({ tipo: 'capitulo', livro: livro3.id, capitulo: 'P02' })
    await expect(
      handler({
        event: { data: { sessaoId: res3.sessaoId, livro: livro3.id, capitulo: 'P02', origem: 'inicio', parte: 0 } },
        runId: 'run-a3-3',
        step: {
          run: async (id: string, fn: () => Promise<any>) => {
            if (id === 'gravar-parecer-auditar-r1') await cancelarRunLocal(res3.sessaoId)
            return fn()
          },
          sendEvent: async () => ({}),
        },
      }),
    ).rejects.toBeInstanceOf(ExecucaoInterrompidaError)
    await expect(readFile(join(livro3.pasta, 'pareceres/P02/rodada-01.json'), 'utf-8')).rejects.toMatchObject({ code: 'ENOENT' })

    // 4. Cancelamento antes de gravar-revisao-r1 (gravarRascunho da revisão)
    const livro4 = await criarLivroNovo()
    const parecerRevise = {
      ...parecerPass,
      verdict: 'revise',
      findings: [
        {
          id: 'F-01',
          severity: 'required',
          basis: 'initial',
          evidence: { kind: 'candidate', quote: 'contou os volumes duas vezes' },
          issue: 'repetição',
          instruction: 'corrija',
        },
      ],
    }
    const revOk = {
      edicoes: [{ findingId: 'F-01', antes: 'contou os volumes duas vezes', depois: 'contou os volumes uma vez' }],
      blockers: [],
    }
    await reiniciarFakes(fakes, {
      'claude:escritor': [{ texto: TEXTO_P02 }],
      'claude:auditor factual': [{ json: parecerRevise }],
      'claude:auditor de voz': [{ json: { chapterId: 'P02', verdict: 'pass', findings: [], resolutions: [] } }],
      'claude:revisor': [{ json: revOk }],
    })
    const res4 = await reservarRun({ tipo: 'capitulo', livro: livro4.id, capitulo: 'P02' })
    await expect(
      handler({
        event: { data: { sessaoId: res4.sessaoId, livro: livro4.id, capitulo: 'P02', origem: 'inicio', parte: 0 } },
        runId: 'run-a3-4',
        step: {
          run: async (id: string, fn: () => Promise<any>) => {
            if (id === 'gravar-revisao-r1') await cancelarRunLocal(res4.sessaoId)
            return fn()
          },
          sendEvent: async () => ({}),
        },
      }),
    ).rejects.toBeInstanceOf(ExecucaoInterrompidaError)
    await expect(readFile(join(livro4.pasta, 'rascunhos/P02/rodada-01.md'), 'utf-8')).rejects.toMatchObject({ code: 'ENOENT' })

    // 5. Cancelamento antes de promover (gravar manuscrito + commit no git)
    const livro5 = await criarLivroNovo()
    const commitsAntes5 = livro5.git('rev-list', '--count', 'HEAD').trim()
    await reiniciarFakes(fakes, {
      'claude:escritor': [{ texto: TEXTO_P02 }],
      'claude:auditor factual': [{ json: parecerPass }],
      'claude:auditor de voz': [{ json: { chapterId: 'P02', verdict: 'pass', findings: [], resolutions: [] } }],
    })
    const ini5 = await post('/plot/capitulos', { livro: livro5.id, capitulo: 'P02' })
    await esperarRunEstado(ini5.corpo.runId, 'esperando_autor')
    await registrarDecisaoDoAutor(livro5.id, { decisao: 'aceitar' })
    await expect(
      handler({
        event: { data: { sessaoId: ini5.corpo.runId, livro: livro5.id, capitulo: 'P02', origem: 'decisao', parte: 0 } },
        runId: 'run-a3-5',
        step: {
          run: async (id: string, fn: () => Promise<any>) => {
            if (id === 'promover') await cancelarRunLocal(ini5.corpo.runId)
            return fn()
          },
          sendEvent: async () => ({}),
        },
      }),
    ).rejects.toBeInstanceOf(ExecucaoInterrompidaError)
    await expect(readFile(join(livro5.pasta, 'manuscrito/P02.md'), 'utf-8')).rejects.toMatchObject({ code: 'ENOENT' })
    expect(livro5.git('rev-list', '--count', 'HEAD').trim()).toBe(commitsAntes5)

    // 6. Cancelamento antes de gravarParecerDeAto (revisão de ato)
    const livro6 = await criarLivroNovo()
    const commitsAntes6 = livro6.git('rev-list', '--count', 'HEAD').trim()
    await reiniciarFakes(fakes, { 'claude:revisor de ato': [{ texto: PARECER_ATO }] })
    const res6 = await reservarRun({ tipo: 'revisao-de-ato', livro: livro6.id, payload: { livro: livro6.id, ato: 'ato1', fase: 'inicio', avisos: [] } })
    await expect(
      handlerRev({
        event: { data: { sessaoId: res6.sessaoId, livro: livro6.id, ato: 'ato1', origem: 'inicio' } },
        runId: 'run-a3-6',
        step: {
          run: async (id: string, fn: () => Promise<any>) => {
            if (id === 'gravar') await cancelarRunLocal(res6.sessaoId)
            return fn()
          },
        },
      }),
    ).rejects.toBeInstanceOf(ExecucaoInterrompidaError)
    await expect(readFile(join(livro6.pasta, 'pareceres/atos/ato1.md'), 'utf-8')).rejects.toMatchObject({ code: 'ENOENT' })
    expect(livro6.git('rev-list', '--count', 'HEAD').trim()).toBe(commitsAntes6)
  })

  it('TOCTOU em gravarParecerDeAto: cancelamento após commit não impede retomada coerente sem pagar CLI nem duplicar commit', async () => {
    const livro = await criarLivroNovo()
    await reiniciarFakes(fakes, { 'claude:revisor de ato': [{ texto: PARECER_ATO }] })
    const ini = await post('/plot/revisoes-de-ato', { livro: livro.id, ato: 'ato1' })
    const fim1 = await esperarRunEstado(ini.corpo.sessaoId, 'concluido')
    const commit1 = String(fim1.resultado.commit)
    const commitsAntes = livro.git('rev-list', '--count', 'HEAD').trim()

    // Simula cancelamento ocorrido entre gravarParecerDeAto (commit já feito) e marcarConcluido (fase ainda em 'gravar'):
    const row = await clienteDoBanco().execute({ sql: `SELECT payload FROM plot_runs WHERE sessao_id = ?`, args: [ini.corpo.sessaoId] })
    const payload = JSON.parse(String(row.rows[0]!.payload)) as Record<string, unknown>
    payload.fase = 'gravar'
    delete payload.resultado
    await clienteDoBanco().execute({
      sql: `UPDATE plot_runs SET estado = 'cancelado', payload = ? WHERE sessao_id = ?`,
      args: [JSON.stringify(payload), ini.corpo.sessaoId],
    })

    const ret = await post(`/plot/runs/${ini.corpo.sessaoId}/retomar`)
    expect(ret.status).toBe(202)
    const fim2 = await esperarRunEstado(ini.corpo.sessaoId, 'concluido')
    expect(fim2.resultado).toMatchObject({ resultado: 'concluido', commit: commit1, arquivo: 'pareceres/atos/ato1.md' })
    expect(livro.git('rev-list', '--count', 'HEAD').trim()).toBe(commitsAntes)
    await conferirChamadas({ 'revisor de ato': 1 })
  })
})
