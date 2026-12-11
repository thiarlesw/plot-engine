// Testes de regressão da Auditoria 3 (itens 1, 2, 3a, 5 e 6).
// Todos exercitam `dist/main.js` contra `inngest-cli start` real e CLIs falsas.
import { fileURLToPath } from 'node:url'
import { execFileSync, spawn, type ChildProcess } from 'node:child_process'
import { mkdir, open, readFile, rm, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { setTimeout as dormir } from 'node:timers/promises'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { clienteDoBanco } from '../../src/banco'
import { pastaDeDados } from '../../src/config'
import { criarFuncaoCapitulo } from '../../src/inngest/capitulo'
import { cancelarRunLocal, ExecucaoInterrompidaError, registrarEventoEnviado, reivindicarExecucao, reservarRetomada, reservarRun } from '../../src/inngest/runs'
import { enviarEvento, idDoEvento, listarRuns, obterRun, runsDoEvento } from './api-local'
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

function ambienteApp(opcoes: { ttlMs?: string; modoProducao?: boolean; tetoPassos?: string } = {}) {
  return {
    PATH: join(fakes, 'bin') + ':/usr/bin:/bin',
    HOME: process.env.HOME ?? '',
    PLOT_DADOS_DIR: dados,
    PLOT_LIVROS_DIR: livros,
    PLOT_RESERVA_TTL_MS: opcoes.ttlMs ?? '30000',
    ...(opcoes.tetoPassos ? { PLOT_TETO_PASSOS_RUN: opcoes.tetoPassos } : {}),
    ...(opcoes.modoProducao ? {} : { INNGEST_DEV: '1' }),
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

async function subirApp(opcoes: { ttlMs?: string; modoProducao?: boolean; tetoPassos?: string } = {}): Promise<void> {
  app = spawn(process.execPath, ['dist/main.js'], {
    cwd: RAIZ,
    env: ambienteApp(opcoes),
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
  const id = `livro-aud3-${seqLivro}`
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
const parecerVozPass = { chapterId: 'P02', verdict: 'pass', findings: [], resolutions: [] }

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
  raiz = await pastaTemp('inngest-aud3')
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

describe('Auditoria 3 — itens 1a, 1b, 1c, 3a, 5 e 6(4) (TTL 500ms)', () => {
  beforeAll(async () => {
    await subirApp({ ttlMs: '500' })
  }, 30_000)

  afterAll(async () => {
    await parar(app)
  }, 15_000)

  beforeEach(async () => {
    await reiniciarFakes(fakes, {})
    await clienteDoBanco().execute('DELETE FROM plot_indisponibilidade').catch(() => undefined)
  })

  it('1a: evento pulado pelo singleton no inngest start real (200 sem data) expira reserva após TTL e aceita novo POST /plot/capitulos', async () => {
    const livro = await criarLivroNovo()
    await reiniciarFakes(fakes, {
      'claude:escritor': [{ texto: TEXTO_P02, esperaMs: 1_200 }, { texto: TEXTO_P02 }],
      'claude:auditor factual': [{ json: parecerPass }, { json: parecerPass }],
      'claude:auditor de voz': [{ json: parecerVozPass }, { json: parecerVozPass }],
    })

    // 1. Dispara run real via evento direto com chaveSingleton padrão (livro.id) para ocupar o singleton no Inngest.
    const sessao1 = 'aud3-1a-s1'
    const agora = new Date().toISOString()
    await clienteDoBanco().execute({
      sql: `INSERT INTO plot_runs (sessao_id, tipo, livro, capitulo, ciclo, alvo, teto, estado, payload, criado_em, atualizado_em)
            VALUES (?, 'capitulo', ?, 'P02', 0, 0, 0, 'reservada', ?, ?, ?)`,
      args: [sessao1, livro.id, JSON.stringify({ livro: livro.id, capitulo: 'P02', fase: 'inicio', avisos: [] }), agora, agora],
    })
    await enviarEvento('plot/capitulo.executar', { sessaoId: sessao1, livro: livro.id, capitulo: 'P02', origem: 'inicio', parte: 0 })
    await esperarChamadaCount('escritor', 1)

    // 2. Enquanto sessao1 segura o singleton no Inngest, envia um 2º evento sem chaveSingleton (pulado pelo singleton real!)
    //    e grava a reserva fantasma com esse eventId real e TTL já curto.
    const envPulado = await enviarEvento('plot/capitulo.executar', { sessaoId: 'aud3-1a-fantasma', livro: livro.id, capitulo: 'P01', origem: 'inicio', parte: 0 })
    const eventIdPulado = idDoEvento(envPulado)
    await dormir(400)
    // Confere diretamente contra o Inngest real que GET /v2/events/{id}/runs devolve 200 sem campo `data`.
    const respInngest = await fetch(`http://127.0.0.1:8288/v2/events/${encodeURIComponent(eventIdPulado)}/runs?limit=40`, {
      headers: { authorization: `Bearer ${CHAVE}` },
    })
    expect(respInngest.status).toBe(200)
    const corpoInngest = (await respInngest.json()) as Record<string, unknown>
    expect(corpoInngest.data).toBeUndefined()

    await esperarRunEstado(sessao1, 'esperando_autor')
    // Encerra sessao1 no banco local para restar apenas a reserva fantasma no livro.
    await cancelarRunLocal(sessao1)

    const reservadoAteVencido = new Date(Date.now() - 100).toISOString()
    await clienteDoBanco().execute({
      sql: `INSERT INTO plot_runs (sessao_id, tipo, livro, capitulo, ciclo, alvo, teto, estado, inngest_event_id, reservado_ate, payload, criado_em, atualizado_em)
            VALUES ('aud3-1a-fantasma', 'capitulo', ?, 'P02', 0, 0, 0, 'reservada', ?, ?, ?, ?, ?)`,
      args: [livro.id, eventIdPulado, reservadoAteVencido, JSON.stringify({ livro: livro.id, capitulo: 'P02', fase: 'inicio', avisos: [] }), agora, agora],
    })

    // 3. Novo POST /plot/capitulos reconcilia contra o Inngest real, expira a reserva fantasma e aceita (202).
    const novo = await post('/plot/capitulos', { livro: livro.id, capitulo: 'P02' })
    expect(novo.status).toBe(202)
    expect((await get('/plot/runs/aud3-1a-fantasma')).corpo.estado).toBe('expirada')
    await esperarRunEstado(novo.corpo.runId, 'esperando_autor')
    await conferirChamadas({ escritor: 2, 'auditor factual': 2, 'auditor de voz': 2 })
  })

  it('1b: cancelar run em reservada (inngest_run_id NULL) e iniciar outra no mesmo livro roda a nova até esperando_autor', async () => {
    const livroA = await criarLivroNovo()
    const livroB = await criarLivroNovo()
    await reiniciarFakes(fakes, {
      'claude:escritor': [{ texto: TEXTO_P02, esperaMs: 2_500 }, { texto: TEXTO_P02 }],
      'claude:auditor factual': [{ json: parecerPass }, { json: parecerPass }],
      'claude:auditor de voz': [{ json: parecerVozPass }, { json: parecerVozPass }],
    })

    const resA = await post('/plot/capitulos', { livro: livroA.id, capitulo: 'P02' })
    expect(resA.status).toBe(202)
    await esperarChamadaCount('escritor', 1)

    // B P01 entra em 'reservada' na fila atrás de A (inngest_run_id ainda NULL) e é cancelada imediatamente antes de B P02.
    const resB1 = await post('/plot/capitulos', { livro: livroB.id, capitulo: 'P01' })
    expect(resB1.status).toBe(202)
    expect((await get(`/plot/runs/${resB1.corpo.runId}`)).corpo.inngestRunId).toBeUndefined()

    const cancB1 = await post(`/plot/runs/${resB1.corpo.runId}/cancelar`)
    expect(cancB1).toMatchObject({ status: 200, corpo: { cancelada: true, estado: 'cancelado' } })

    const resB2 = await post('/plot/capitulos', { livro: livroB.id, capitulo: 'P02' })
    expect(resB2.status).toBe(202)

    await Promise.all([
      esperarRunEstado(resA.corpo.runId, 'esperando_autor'),
      esperarRunEstado(resB2.corpo.runId, 'esperando_autor'),
    ])
    expect((await get(`/plot/runs/${resB1.corpo.runId}`)).corpo.estado).toBe('cancelado')
    await conferirChamadas({ escritor: 2, 'auditor factual': 2, 'auditor de voz': 2 })
  })

  it('1c: POST /plot/runs/:id/retomar também reconcilia reservas vencidas contra o Inngest real', async () => {
    const livro = await criarLivroNovo()
    await reiniciarFakes(fakes, {
      'claude:escritor': [{ texto: TEXTO_P02, esperaMs: 1_000 }],
      'claude:auditor factual': [{ json: parecerPass }],
      'claude:auditor de voz': [{ json: parecerVozPass }],
    })

    // Gera evento real pulado pelo singleton no Inngest.
    const s1 = 'aud3-1c-s1'
    const agora = new Date().toISOString()
    await clienteDoBanco().execute({
      sql: `INSERT INTO plot_runs (sessao_id, tipo, livro, capitulo, ciclo, alvo, teto, estado, payload, criado_em, atualizado_em)
            VALUES (?, 'capitulo', ?, 'P02', 0, 0, 0, 'reservada', ?, ?, ?)`,
      args: [s1, livro.id, JSON.stringify({ livro: livro.id, capitulo: 'P02', fase: 'inicio', avisos: [] }), agora, agora],
    })
    await enviarEvento('plot/capitulo.executar', { sessaoId: s1, livro: livro.id, capitulo: 'P02', origem: 'inicio', parte: 0 })
    await esperarChamadaCount('escritor', 1)
    const envPulado = await enviarEvento('plot/capitulo.executar', { sessaoId: 'aud3-1c-fantasma', livro: livro.id, capitulo: 'P01', origem: 'inicio', parte: 0 })
    const eventIdPulado = idDoEvento(envPulado)
    await esperarRunEstado(s1, 'esperando_autor')
    await cancelarRunLocal(s1)

    // Caso 1: outra reserva fantasma vencida bloqueando o livro -> retomar da run falhada reconcilia e passa (202).
    await reiniciarFakes(fakes, {
      'claude:escritor': [{ texto: TEXTO_P02 }],
      'claude:auditor factual': [{ json: parecerPass }],
      'claude:auditor de voz': [{ json: parecerVozPass }],
    })
    const vencida = new Date(Date.now() - 100).toISOString()
    await clienteDoBanco().execute({
      sql: `INSERT INTO plot_runs (sessao_id, tipo, livro, capitulo, ciclo, alvo, teto, estado, inngest_event_id, reservado_ate, payload, criado_em, atualizado_em)
            VALUES ('aud3-1c-fantasma', 'capitulo', ?, 'P02', 0, 0, 0, 'reservada', ?, ?, ?, ?, ?)`,
      args: [livro.id, eventIdPulado, vencida, JSON.stringify({ livro: livro.id, capitulo: 'P02', fase: 'inicio', avisos: [] }), agora, agora],
    })
    await clienteDoBanco().execute({
      sql: `INSERT INTO plot_runs (sessao_id, tipo, livro, capitulo, ciclo, alvo, teto, estado, payload, criado_em, atualizado_em)
            VALUES ('aud3-1c-falhada', 'capitulo', ?, 'P02', 0, 0, 0, 'falhou', ?, ?, ?)`,
      args: [livro.id, JSON.stringify({ livro: livro.id, capitulo: 'P02', fase: 'inicio', avisos: [] }), agora, agora],
    })

    const ret = await post('/plot/runs/aud3-1c-falhada/retomar')
    expect(ret.status).toBe(202)
    expect((await get('/plot/runs/aud3-1c-fantasma')).corpo.estado).toBe('expirada')
    await esperarRunEstado('aud3-1c-falhada', 'esperando_autor')
    await conferirChamadas({ escritor: 1, 'auditor factual': 1, 'auditor de voz': 1 })
  })

  it('3a: decidir aceitar enfileirado atrás de outro livro -> cancelar -> retomar/decidir não promove até nova decisão', async () => {
    const livroA = await criarLivroNovo()
    const livroB = await criarLivroNovo()
    await reiniciarFakes(fakes, {
      'claude:escritor': [{ texto: TEXTO_P02 }, { texto: TEXTO_P02, esperaMs: 2_500 }],
      'claude:auditor factual': [{ json: parecerPass }, { json: parecerPass }],
      'claude:auditor de voz': [{ json: parecerVozPass }, { json: parecerVozPass }],
    })

    // 1. Livro B chega a esperando_autor.
    const iniB = await post('/plot/capitulos', { livro: livroB.id, capitulo: 'P02' })
    await esperarRunEstado(iniB.corpo.runId, 'esperando_autor')
    const commitsAntesB = livroB.git('rev-list', '--count', 'HEAD').trim()

    // 2. Livro A ocupa a fila global com escritor lento.
    const iniA = await post('/plot/capitulos', { livro: livroA.id, capitulo: 'P02' })
    expect(iniA.status).toBe(202)
    await esperarChamadaCount('escritor', 2)

    // 3. Livro B decide 'aceitar' (enfileirado atrás de A) e é cancelado antes de executar.
    const dec1 = await post('/plot/decidir', { livro: livroB.id, decisao: 'aceitar' })
    expect(dec1.status).toBe(202)
    const canc = await post(`/plot/runs/${iniB.corpo.runId}/cancelar`)
    expect(canc).toMatchObject({ status: 200, corpo: { cancelada: true, estado: 'cancelado' } })

    // 4. Quando A termina, nada foi promovido em B e plot_decisoes do ciclo 0 foi descartada.
    await esperarRunEstado(iniA.corpo.runId, 'esperando_autor')
    await dormir(500)
    expect((await get(`/plot/runs/${iniB.corpo.runId}`)).corpo.estado).toBe('cancelado')
    expect(livroB.git('rev-list', '--count', 'HEAD').trim()).toBe(commitsAntesB)
    await expect(readFile(join(livroB.pasta, 'manuscrito/P02.md'), 'utf-8')).rejects.toMatchObject({ code: 'ENOENT' })
    const decs = await clienteDoBanco().execute({
      sql: 'SELECT decisao FROM plot_decisoes WHERE sessao_id = ? AND ciclo = 0',
      args: [iniB.corpo.runId],
    })
    expect(decs.rows).toHaveLength(0)

    // 5. Retomar devolve B a esperando_autor sem promover e sem chamadas pagas; só uma nova decisão encerra.
    const ret = await post(`/plot/runs/${iniB.corpo.runId}/retomar`)
    expect(ret.status).toBe(202)
    await esperarRunEstado(iniB.corpo.runId, 'esperando_autor')
    expect(livroB.git('rev-list', '--count', 'HEAD').trim()).toBe(commitsAntesB)
    await expect(readFile(join(livroB.pasta, 'manuscrito/P02.md'), 'utf-8')).rejects.toMatchObject({ code: 'ENOENT' })

    const dec2 = await post('/plot/decidir', { livro: livroB.id, decisao: 'descartar' })
    expect(dec2.status).toBe(202)
    await esperarRunEstado(iniB.corpo.runId, 'descartado')
    expect(livroB.git('rev-list', '--count', 'HEAD').trim()).toBe(commitsAntesB)
    await conferirChamadas({ escritor: 2, 'auditor factual': 2, 'auditor de voz': 2 })
  })

  it('5 (integração): R1 cancelada sem chegar ao Inngest + retomar cria R2; onFailure/escrita de R1 não derruba R2', async () => {
    const livro = await criarLivroNovo()
    await reiniciarFakes(fakes, {
      'claude:escritor': [{ tipo: 'erro', esperaMs: 1_500 }, { texto: TEXTO_P02 }],
      'claude:auditor factual': [{ json: parecerPass }],
      'claude:auditor de voz': [{ json: parecerVozPass }],
    })

    // R1 começa no app e trava no escritor que vai falhar (disparando onFailure em R1).
    const r1 = await post('/plot/capitulos', { livro: livro.id, capitulo: 'P02' })
    expect(r1.status).toBe(202)
    await esperarChamadaCount('escritor', 1)
    const estadoR1 = await get(`/plot/runs/${r1.corpo.runId}`)
    const runIdR1 = String(estadoR1.corpo.inngestRunId)
    expect(runIdR1).toBeTruthy()

    // Simula cancelamento local com falha em avisar o Inngest (chama cancelarRunLocal direto no processo do teste,
    // sem enviar cancelOn nem /v2/runs/:id/cancel nem abortarExecucaoLocal no processo da app).
    await cancelarRunLocal(r1.corpo.runId)

    // Retomar cria R2 na mesma sessão enquanto R1 ainda está no step escritor dentro da app!
    const ret = await post(`/plot/runs/${r1.corpo.runId}/retomar`)
    expect(ret.status).toBe(202)

    // R1 falha por cota (dispara onFailure com run_id=R1), que NÃO pode derrubar R2; R2 assume e chega a esperando_autor.
    const fim = await esperarRunEstado(r1.corpo.runId, 'esperando_autor', 45_000)
    expect(fim.inngestRunId).not.toBe(runIdR1)
    await conferirChamadas({ escritor: 2, 'auditor factual': 1, 'auditor de voz': 1 })

    // Simula também R1 já após iniciar-ou-retomar tentando gravar-rascunho-0 enquanto R2 já assumiu: R1 é recusada.
    const handler = criarFuncaoCapitulo({ createFunction: (_cfg: unknown, fn: any) => fn }) as (ctx: any) => Promise<any>
    const livro2 = await criarLivroNovo()
    await reiniciarFakes(fakes, { 'claude:escritor': [{ texto: TEXTO_P02 }] })
    const sessao2 = await reservarRun({ tipo: 'capitulo', livro: livro2.id, capitulo: 'P02' })
    await reivindicarExecucao(sessao2.sessaoId, 'run-velha-1')

    await expect(
      handler({
        event: { data: { sessaoId: sessao2.sessaoId, livro: livro2.id, capitulo: 'P02', origem: 'inicio', parte: 0 } },
        runId: 'run-velha-1',
        step: {
          run: async (id: string, fn: () => Promise<any>) => {
            if (id === 'gravar-rascunho-0') {
              await cancelarRunLocal(sessao2.sessaoId)
              await reservarRetomada(sessao2.sessaoId)
              await reivindicarExecucao(sessao2.sessaoId, 'run-nova-2')
            }
            return fn()
          },
          sendEvent: async () => ({}),
        },
      }),
    ).rejects.toBeInstanceOf(ExecucaoInterrompidaError)
    await expect(readFile(join(livro2.pasta, 'rascunhos/P02/rodada-00.md'), 'utf-8')).rejects.toMatchObject({ code: 'ENOENT' })
    expect((await get(`/plot/runs/${sessao2.sessaoId}`)).corpo.estado).toBe('em_execucao')
    expect((await get(`/plot/runs/${sessao2.sessaoId}`)).corpo.inngestRunId).toBe('run-nova-2')
  }, 60_000)

  it('6(4a): retomada de fase concluido cobre aceitar e bloqueado sem duplicar commit nem travar o livro', async () => {
    // 1. Caso aceitar:
    const livroAceitar = await criarLivroNovo()
    await reiniciarFakes(fakes, {
      'claude:escritor': [{ texto: TEXTO_P02 }],
      'claude:auditor factual': [{ json: parecerPass }],
      'claude:auditor de voz': [{ json: parecerVozPass }],
    })
    const iniAceitar = await post('/plot/capitulos', { livro: livroAceitar.id, capitulo: 'P02' })
    await esperarRunEstado(iniAceitar.corpo.runId, 'esperando_autor')
    await post('/plot/decidir', { livro: livroAceitar.id, decisao: 'aceitar' })
    const fimAceitar = await esperarRunEstado(iniAceitar.corpo.runId, 'concluido')
    const commitsAntes = livroAceitar.git('rev-list', '--count', 'HEAD').trim()

    await clienteDoBanco().execute({
      sql: `UPDATE plot_runs SET estado = 'cancelado' WHERE sessao_id = ?`,
      args: [iniAceitar.corpo.runId],
    })
    expect((await post(`/plot/runs/${iniAceitar.corpo.runId}/retomar`)).status).toBe(202)
    const retomadoAceitar = await esperarRunEstado(iniAceitar.corpo.runId, 'concluido', 15_000)
    expect(retomadoAceitar.resultado).toMatchObject({ decisao: 'aceitar', commit: fimAceitar.resultado.commit })
    expect(livroAceitar.git('rev-list', '--count', 'HEAD').trim()).toBe(commitsAntes)
    // Livro destravado: novo início aceito (202).
    const posAceitar = await post('/plot/capitulos', { livro: livroAceitar.id, capitulo: 'P01' })
    expect(posAceitar.status).toBe(202)
    await post(`/plot/runs/${posAceitar.corpo.runId}/cancelar`)

    // 2. Caso bloqueado:
    const livroBloq = await criarLivroNovo()
    await rm(join(livroBloq.pasta, 'planejamento/MAPA.md'))
    const iniBloq = await post('/plot/capitulos', { livro: livroBloq.id, capitulo: 'P02' })
    const fimBloq = await esperarRunEstado(iniBloq.corpo.runId, 'concluido')
    expect(fimBloq.resultado).toMatchObject({ decisao: 'bloqueado' })

    await clienteDoBanco().execute({
      sql: `UPDATE plot_runs SET estado = 'cancelado' WHERE sessao_id = ?`,
      args: [iniBloq.corpo.runId],
    })
    expect((await post(`/plot/runs/${iniBloq.corpo.runId}/retomar`)).status).toBe(202)
    const retomadoBloq = await esperarRunEstado(iniBloq.corpo.runId, 'concluido', 15_000)
    expect(retomadoBloq.resultado).toMatchObject({
      decisao: 'bloqueado',
      bloqueios: ['Arquivo declarado não existe (plano): planejamento/MAPA.md'],
    })
    // Livro destravado: novo início aceito (202).
    const posBloq = await post('/plot/capitulos', { livro: livroBloq.id, capitulo: 'P01' })
    expect(posBloq.status).toBe(202)
    await post(`/plot/runs/${posBloq.corpo.runId}/cancelar`)
    await conferirChamadas({ escritor: 1, 'auditor factual': 1, 'auditor de voz': 1 })
  })
})

describe('Auditoria 3 — itens 2 e 6(2): modo produção (sem INNGEST_DEV) sem vazar INNGEST_* para CLIs', () => {
  beforeAll(async () => {
    await subirApp({ modoProducao: true })
  }, 30_000)

  afterAll(async () => {
    await parar(app)
  }, 15_000)

  beforeEach(async () => {
    await reiniciarFakes(fakes, {})
    await clienteDoBanco().execute('DELETE FROM plot_indisponibilidade').catch(() => undefined)
  })

  it('2 e 6(2): em modo produção (sem INNGEST_DEV, com chaves), capítulo vai a esperando_autor e cancela; nenhuma INNGEST_* chega a claude nem agy', async () => {
    const livro = await criarLivroNovo()
    await reiniciarFakes(fakes, {
      'claude:escritor': [{ texto: TEXTO_P02 }],
      'claude:auditor factual': [{ json: parecerPass }],
      'claude:auditor de voz': [{ json: parecerVozPass }],
      'claude:revisor de ato': [{ texto: PARECER_ATO }],
    })

    const iniCap = await post('/plot/capitulos', { livro: livro.id, capitulo: 'P02' })
    expect(iniCap.status).toBe(202)
    await esperarRunEstado(iniCap.corpo.runId, 'esperando_autor')

    const canc = await post(`/plot/runs/${iniCap.corpo.runId}/cancelar`)
    expect(canc).toMatchObject({ status: 200, corpo: { cancelada: true, estado: 'cancelado' } })

    const iniRev = await post('/plot/revisoes-de-ato', { livro: livro.id, ato: 'ato1' })
    expect(iniRev.status).toBe(202)
    await esperarRunEstado(iniRev.corpo.sessaoId, 'concluido')

    await conferirChamadas({ escritor: 1, 'auditor factual': 1, 'auditor de voz': 1, 'revisor de ato': 1 })
    const chamadas = await lerChamadas(fakes)
    for (const c of chamadas) {
      const vazadas = (c.envKeys ?? []).filter((k) => k.startsWith('INNGEST_'))
      expect(vazadas, `CLI ${c.cli} (${c.papel}) recebeu chaves INNGEST_*`).toEqual([])
    }
  })
})

describe('Auditoria 3 — item 6(4b): PLOT_TETO_PASSOS_RUN lido do ambiente pelo processo real', () => {
  beforeAll(async () => {
    await subirApp({ tetoPassos: '5' })
  }, 30_000)

  afterAll(async () => {
    await parar(app)
  }, 15_000)

  beforeEach(async () => {
    await reiniciarFakes(fakes, {})
    await clienteDoBanco().execute('DELETE FROM plot_indisponibilidade').catch(() => undefined)
  })

  it('PLOT_TETO_PASSOS_RUN=5 força continuação em run nova em POST /plot/capitulos normal', async () => {
    const livro = await criarLivroNovo()
    await reiniciarFakes(fakes, {
      'claude:escritor': [{ texto: TEXTO_P02 }],
      'claude:auditor factual': [{ json: parecerPass }],
      'claude:auditor de voz': [{ json: parecerVozPass }],
    })

    const ini = await post('/plot/capitulos', { livro: livro.id, capitulo: 'P02' })
    expect(ini.status).toBe(202)
    await esperarRunEstado(ini.corpo.runId, 'esperando_autor')
    await conferirChamadas({ escritor: 1, 'auditor factual': 1, 'auditor de voz': 1 })

    const runs = await listarRuns()
    const detalhes = await Promise.all(runs.slice(0, 15).map((r) => obterRun(r.id)))
    expect(
      detalhes.some((d) => {
        const out = d?.output as { sessaoId?: string; continuacao?: boolean; parte?: number } | undefined
        return out?.sessaoId === ini.corpo.runId && out?.continuacao === true && Number(out?.parte) > 0
      }),
    ).toBe(true)
  }, 60_000)
})
