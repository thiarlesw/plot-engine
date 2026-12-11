// Fase 3: testes de comportamento da revisão de ato no Inngest
// + servidor Hono (127.0.0.1:4112) contra `inngest start` (127.0.0.1:8288).
// Somente CLIs falsas, com conferência exata de chamadas por papel em todo cenário.
import { fileURLToPath } from 'node:url'
import { execFileSync, spawn, type ChildProcess } from 'node:child_process'
import { mkdir, open, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { setTimeout as dormir } from 'node:timers/promises'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { clienteDoBanco } from '../../src/banco'
import { marcaDe } from '../../src/models/indisponibilidade'
import { enviarEvento, idDoEvento, runsDoEvento } from './api-local'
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
const ATOS = [
  { id: 'ato1', titulo: 'Chegada', ultimoCapitulo: 'P01' },
  { id: 'ato2', ultimoCapitulo: 'P02' },
]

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

async function lerEventosBrutosDasFakes(): Promise<Array<{ evento: 'inicio' | 'fim'; cli: string; papel: string; indice: number; em?: number }>> {
  const texto = await readFile(join(fakes, 'chamadas.jsonl'), 'utf-8')
  return texto
    .split('\n')
    .filter(Boolean)
    .map((l) => JSON.parse(l) as { evento: 'inicio' | 'fim'; cli: string; papel: string; indice: number; em?: number })
}

async function criarLivroNovo(opcoes: { atos?: unknown[]; semGit?: boolean } = { atos: ATOS }) {
  seqLivro++
  const id = `livro-f3-${seqLivro}`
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
  await escrever('livro.json', JSON.stringify({ language: 'en-US', chapters: defs, ...(opcoes.atos ? { atos: opcoes.atos } : {}) }))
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
  if (!opcoes.semGit) {
    git('init', '-q', '-b', 'main')
    git('add', '-A')
    git('commit', '-q', '-m', 'base')
  }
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

const PARECER = `## Veredito

O ato se sustenta, com um risco de repetição.

## Macro

### Arco

Remi chega e fica.

${secaoDimensoes('Remi conferiu o guindaste e a lanterna do cais')}
## Micro

### P01

- **Capítulo:** P01
- **Trecho:** "Remi conferiu o guindaste e a lanterna do cais"
- **Problema:** o gesto de conferir volta nos outros capítulos.
- **Gravidade:** gosto
- **Sugestão:** variar o gesto.

## Repetições entre capítulos

| Expressão | Onde | Vezes |
|---|---|---|
| conferiu | P01 | 1 |

## O que funciona e deve ser preservado

O fecho "FINAL-DE-P01: a porta se fechou."
`
const PARECER_FALSO = PARECER.replace('Remi conferiu o guindaste e a lanterna do cais', 'Remi conferiu o farol e a bússola do cais')

beforeAll(async () => {
  await exigirAmbienteDeTesteLimpo()
  raiz = await pastaTemp('revisao-ato-inngest')
  fakes = join(raiz, 'fakes')
  dados = join(raiz, 'dados')
  livros = join(raiz, 'livros')
  sqlite = join(raiz, 'inngest-sqlite')
  logs = join(raiz, 'logs')
  await Promise.all([mkdir(fakes), mkdir(dados), mkdir(livros), mkdir(sqlite), mkdir(logs)])

  process.env.PLOT_DADOS_DIR = dados
  process.env.PLOT_LIVROS_DIR = livros
  await instalarClisFalsas(fakes, {})

  const resolvido = (cli: string) => execFileSync('/usr/bin/which', [cli], { env: ambienteApp(), encoding: 'utf-8' }).trim()
  for (const cli of ['claude', 'agy']) {
    if (resolvido(cli) !== join(fakes, 'bin', cli)) throw new Error(`CLI ${cli} fora do bin falso`)
  }

  const build = spawn(process.execPath, ['scripts/build-inngest.mjs'], { cwd: RAIZ, stdio: 'inherit' })
  const code = await new Promise<number | null>((resolve) => build.once('exit', resolve))
  if (code !== 0) throw new Error(`build falhou: ${code}`)

  await subirInngest()
  await subirApp()
}, 60_000)

afterAll(async () => {
  await parar(app)
  await parar(servidor)
  delete process.env.PLOT_DADOS_DIR
  delete process.env.PLOT_LIVROS_DIR
}, 30_000)

describe('Fase 3 — revisão de ato no Inngest', () => {
  it('POST /plot/revisoes-de-ato valida entrada e o claude lê o ato com cwd preso, grava parecer e comita no git', async () => {
    const ruim = await post('/plot/revisoes-de-ato', { livro: 'sem-ato' })
    expect(ruim.status).toBe(400)
    expect(ruim.corpo.aceita).toBe(false)

    const livro = await criarLivroNovo()
    await reiniciarFakes(fakes, { 'claude:revisor de ato': [{ texto: PARECER }] })

    const ini = await post('/plot/revisoes-de-ato', { livro: livro.id, ato: 'ato1' })
    expect(ini.status).toBe(202)
    expect(ini.corpo.sessaoId).toBeTruthy()
    expect(ini.corpo.runId).toBe(ini.corpo.sessaoId)

    const fim = await esperarRunEstado(ini.corpo.sessaoId, 'concluido')
    expect(fim.tipo).toBe('revisao-de-ato')
    expect(fim.ato).toBe('ato1')
    expect(fim.resultado).toMatchObject({
      resultado: 'concluido',
      ato: 'ato1',
      capitulos: ['P01'],
      arquivo: 'pareceres/atos/ato1.md',
      trechosCitados: 8,
      trechosConferidos: 8,
    })

    await conferirChamadas({ 'revisor de ato': 1 })
    const chamadas = await lerChamadas(fakes)
    const chamada = chamadas[0]! as typeof chamadas[0] & { cwd?: string }
    expect(await realpath(chamada.cwd!)).toBe(await realpath(livro.pasta))
    expect(chamada.args[chamada.args.indexOf('--model') + 1]).toBe('opus')
    expect(chamada.args).toContain('--restricted')
    for (const caminho of ['manuscrito/P01.md', 'CANON.md', 'VOZ.md', 'planejamento/MAPA.md', 'planejamento/CONCEPCAO.md']) {
      expect(chamada.usuario).toContain(caminho)
    }
    expect(chamada.usuario).not.toContain('manuscrito/P02.md')
    expect(chamada.usuario).not.toContain('Remi conferiu o guindaste')
    expect(chamada.usuario).not.toContain('CANON-DO-TESTE')

    expect(await readFile(join(livro.pasta, 'pareceres/atos/ato1.md'), 'utf-8')).toBe(PARECER)
    expect(livro.git('log', '-1', '--format=%s').trim()).toBe('Parecer do revisor de ato: ato ato1 (Chegada), capítulos P01 a P01')
    expect(livro.git('show', '--stat', '--format=', 'HEAD')).toContain('pareceres/atos/ato1.md')
    expect(livro.git('status', '--porcelain').trim()).toBe('')
    expect(fim.resultado.commit).toBe(livro.git('rev-parse', 'HEAD').trim())
  })

  it('o livro inteiro vale quando todos os manuscritos existem', async () => {
    const livro = await criarLivroNovo()
    await writeFile(join(livro.pasta, 'manuscrito/P02.md'), `${TEXTO_P02}\n`)
    livro.git('add', 'manuscrito/P02.md')
    livro.git('commit', '-q', '-m', 'aceita P02')

    await reiniciarFakes(fakes, { 'claude:revisor de ato': [{ texto: PARECER }] })
    const ini = await post('/plot/revisoes-de-ato', { livro: livro.id, ato: 'livro' })
    expect(ini.status).toBe(202)
    const fim = await esperarRunEstado(ini.corpo.sessaoId, 'concluido')
    expect(fim.resultado).toMatchObject({
      resultado: 'concluido',
      ato: 'livro',
      capitulos: ['P01', 'P02'],
      arquivo: 'pareceres/atos/livro.md',
    })
    await conferirChamadas({ 'revisor de ato': 1 })
    expect((await lerChamadas(fakes))[0]!.usuario).toContain('manuscrito/P02.md')
  })

  it('bloqueio sem manuscrito, ato inexistente e sem git: resultado bloqueado sem chamar CLI e sem gravar', async () => {
    await reiniciarFakes(fakes, {})
    const livroSemManuscrito = await criarLivroNovo()
    for (const ato of ['ato2', 'livro']) {
      const ini = await post('/plot/revisoes-de-ato', { livro: livroSemManuscrito.id, ato })
      expect(ini.status).toBe(202)
      const fim = await esperarRunEstado(ini.corpo.sessaoId, 'concluido')
      expect(fim.resultado).toMatchObject({ resultado: 'bloqueado', ato })
      expect(fim.resultado.bloqueios.join(' ')).toContain('P02 (manuscrito/P02.md)')
    }
    expect(livroSemManuscrito.git('status', '--porcelain').trim()).toBe('')

    const atoInexistente = await post('/plot/revisoes-de-ato', { livro: livroSemManuscrito.id, ato: 'ato9' })
    const fimInexistente = await esperarRunEstado(atoInexistente.corpo.sessaoId, 'concluido')
    expect(fimInexistente.resultado).toMatchObject({ resultado: 'bloqueado', ato: 'ato9' })
    expect(fimInexistente.resultado.bloqueios.join(' ')).toContain('não existe')

    const livroSemGit = await criarLivroNovo({ atos: ATOS, semGit: true })
    const semGit = await post('/plot/revisoes-de-ato', { livro: livroSemGit.id, ato: 'ato1' })
    const fimSemGit = await esperarRunEstado(semGit.corpo.sessaoId, 'concluido')
    expect(fimSemGit.resultado).toMatchObject({ resultado: 'bloqueado', ato: 'ato1' })
    expect(fimSemGit.resultado.bloqueios.join(' ')).toContain('não é um repositório git')

    await conferirChamadas({})
  })

  it('citação falsa fora do step: um único reenvio com o erro anexado e ambos gravados nos recibos', async () => {
    const livro = await criarLivroNovo()
    await reiniciarFakes(fakes, { 'claude:revisor de ato': [{ texto: PARECER_FALSO }, { texto: PARECER }] })

    const ini = await post('/plot/revisoes-de-ato', { livro: livro.id, ato: 'ato1' })
    const fim = await esperarRunEstado(ini.corpo.sessaoId, 'concluido')
    expect(fim.resultado).toMatchObject({ resultado: 'concluido', trechosCitados: 8, trechosConferidos: 8 })

    await conferirChamadas({ 'revisor de ato': 2 })
    const chamadas = await lerChamadas(fakes)
    expect(chamadas[1]!.usuario).toContain('# Erro na resposta anterior')
    expect(chamadas[1]!.usuario).toContain('farol e a bússola')

    const recibos = await clienteDoBanco().execute({
      sql: 'SELECT efeito, valido FROM plot_recibos WHERE run = ? ORDER BY rowid',
      args: [ini.corpo.sessaoId],
    })
    expect(recibos.rows.map((r) => `${r.efeito}:${r.valido}`)).toEqual(['revisar-ato:0', 'revisar-ato:reenvio:1'])
  })

  it('duas falhas por citação falsa: run falha sem gravar parecer nem sujar o git', async () => {
    const livro = await criarLivroNovo()
    await reiniciarFakes(fakes, { 'claude:revisor de ato': [{ texto: PARECER_FALSO }, { texto: PARECER_FALSO }] })

    const ini = await post('/plot/revisoes-de-ato', { livro: livro.id, ato: 'ato1' })
    const falhou = await esperarRunEstado(ini.corpo.sessaoId, 'falhou')
    expect(falhou.erro).toContain('citações que não estão nos capítulos duas vezes')

    await conferirChamadas({ 'revisor de ato': 2 })
    await expect(readFile(join(livro.pasta, 'pareceres/atos/ato1.md'), 'utf-8')).rejects.toMatchObject({ code: 'ENOENT' })
    expect(livro.git('status', '--porcelain').trim()).toBe('')
  })

  it('retries: 0, sem fallback e onFailure atualizando plot_runs (claude com erro)', async () => {
    const livro = await criarLivroNovo()
    await reiniciarFakes(fakes, { 'claude:revisor de ato': [{ tipo: 'erro' }] })

    const ini = await post('/plot/revisoes-de-ato', { livro: livro.id, ato: 'ato1' })
    const falhou = await esperarRunEstado(ini.corpo.sessaoId, 'falhou')
    expect(falhou.erro).toMatch(/falha transitória/i)
    await conferirChamadas({ 'revisor de ato': 1 })
  })

  it('conta do claude suspensa (revisor de ato) marca plot_indisponibilidade, bloqueia próxima run sem abrir CLI e limpa pela rota', async () => {
    const livro = await criarLivroNovo()
    await reiniciarFakes(fakes, { 'claude:revisor de ato': [{ tipo: 'conta' }, { texto: PARECER }] })

    const r1 = await post('/plot/revisoes-de-ato', { livro: livro.id, ato: 'ato1' })
    await esperarRunEstado(r1.corpo.sessaoId, 'falhou')
    expect(await marcaDe('claude')).toMatchObject({ statusCode: 403 })
    await conferirChamadas({ 'revisor de ato': 1 })

    const r2 = await post('/plot/revisoes-de-ato', { livro: livro.id, ato: 'ato1' })
    await esperarRunEstado(r2.corpo.sessaoId, 'falhou')
    await conferirChamadas({ 'revisor de ato': 1 })

    const limpou = await post('/plot/limpar-indisponibilidade', { cli: 'claude' })
    expect(limpou).toEqual({ status: 200, corpo: { limpada: true, mensagem: 'CLI claude liberada.' } })

    const r3 = await post('/plot/revisoes-de-ato', { livro: livro.id, ato: 'ato1' })
    await esperarRunEstado(r3.corpo.sessaoId, 'concluido')
    await conferirChamadas({ 'revisor de ato': 2 })
  })

  it('um por livro (409 + singleton + reserva órfã) sem bloquear capítulo do mesmo livro', async () => {
    const livro = await criarLivroNovo()
    await reiniciarFakes(fakes, {
      'claude:escritor': [{ texto: TEXTO_P02 }],
      'claude:auditor factual': [{ json: parecerPass }],
      'claude:auditor de voz': [{ json: { chapterId: 'P02', verdict: 'pass', findings: [], resolutions: [] } }],
      'claude:revisor de ato': [{ texto: PARECER, esperaMs: 800 }],
    })

    // 1. Capítulo esperando o autor no mesmo livro não bloqueia a revisão de ato.
    const cap = await post('/plot/capitulos', { livro: livro.id, capitulo: 'P02' })
    expect(cap.status).toBe(202)
    await esperarRunEstado(cap.corpo.sessaoId, 'esperando_autor')

    // 2. Duas revisões simultâneas no mesmo livro: uma 202 e outra 409 em português.
    const [a, b] = await Promise.all([
      post('/plot/revisoes-de-ato', { livro: livro.id, ato: 'ato1' }),
      post('/plot/revisoes-de-ato', { livro: livro.id, ato: 'ato1' }),
    ])
    expect([a.status, b.status].sort((x, y) => x - y)).toEqual([202, 409])
    const vencedora = a.status === 202 ? a.corpo.sessaoId : b.corpo.sessaoId
    const perdedora = a.status === 409 ? a : b
    expect(perdedora.corpo.mensagem).toContain('já tem uma revisão de ato')

    const fimRev = await esperarRunEstado(vencedora, 'concluido')
    expect(fimRev.resultado).toMatchObject({ resultado: 'concluido', ato: 'ato1' })

    // O capítulo continua esperando normalmente e pode ser aceito depois.
    const dec = await post('/plot/decidir', { livro: livro.id, decisao: 'aceitar' })
    expect(dec.status).toBe(202)
    await esperarRunEstado(cap.corpo.sessaoId, 'concluido')
    await conferirChamadas({ escritor: 1, 'auditor factual': 1, 'auditor de voz': 1, 'revisor de ato': 1 })

    // 3. Reserva órfã expirada de revisão de ato não trava o livro.
    const livroOrfa = await criarLivroNovo()
    const vencida = new Date(Date.now() - 5_000).toISOString()
    await clienteDoBanco().execute({
      sql: `INSERT INTO plot_runs (sessao_id, tipo, livro, ciclo, alvo, teto, estado, payload, reservado_ate, criado_em, atualizado_em)
            VALUES ('rev-orfa-1', 'revisao-de-ato', ?, 0, 0, 0, 'reservada', ?, ?, ?, ?)`,
      args: [livroOrfa.id, JSON.stringify({ livro: livroOrfa.id, ato: 'ato1', fase: 'inicio', avisos: [] }), vencida, vencida, vencida],
    })
    await reiniciarFakes(fakes, { 'claude:revisor de ato': [{ texto: PARECER }] })
    const aposOrfa = await post('/plot/revisoes-de-ato', { livro: livroOrfa.id, ato: 'ato1' })
    expect(aposOrfa.status).toBe(202)
    expect((await get('/plot/runs/rev-orfa-1')).corpo.estado).toBe('expirada')
    await esperarRunEstado(aposOrfa.corpo.sessaoId, 'concluido')
    await conferirChamadas({ 'revisor de ato': 1 })

    // 4. Singleton por livro como segunda guarda impede duas execuções diretas simultâneas da revisão de ato.
    const livroSingleton = await criarLivroNovo()
    await reiniciarFakes(fakes, { 'claude:revisor de ato': [{ texto: PARECER, esperaMs: 1_200 }] })
    const agora = new Date().toISOString()
    await clienteDoBanco().execute({
      sql: `INSERT INTO plot_runs (sessao_id, tipo, livro, ciclo, alvo, teto, estado, payload, criado_em, atualizado_em)
            VALUES ('rev-sing-1', 'revisao-de-ato', ?, 0, 0, 0, 'reservada', ?, ?, ?)`,
      args: [livroSingleton.id, JSON.stringify({ livro: livroSingleton.id, ato: 'ato1', fase: 'inicio', avisos: [] }), agora, agora],
    })
    await clienteDoBanco().execute({
      sql: `INSERT INTO plot_runs (sessao_id, tipo, livro, ciclo, alvo, teto, estado, payload, criado_em, atualizado_em)
            VALUES ('rev-sing-2', 'sonda', ?, 0, 0, 0, 'reservada', ?, ?, ?)`,
      args: [livroSingleton.id, JSON.stringify({ livro: livroSingleton.id, ato: 'ato1', fase: 'inicio', avisos: [] }), agora, agora],
    })
    await enviarEvento('plot/revisao-de-ato.executar', { sessaoId: 'rev-sing-1', livro: livroSingleton.id, ato: 'ato1', origem: 'inicio' })
    await esperarChamadaCount('revisor de ato', 1)
    const envRev2 = await enviarEvento('plot/revisao-de-ato.executar', { sessaoId: 'rev-sing-2', livro: livroSingleton.id, ato: 'ato1', origem: 'inicio' })
    const revEventId2 = idDoEvento(envRev2)
    await esperarRunEstado('rev-sing-1', 'concluido')
    await dormir(500)
    const runsRev2 = await runsDoEvento(revEventId2)
    expect(runsRev2.filter((r) => r.status !== 'SKIPPED')).toHaveLength(0)
    expect((await get('/plot/runs/rev-sing-2')).corpo.estado).toBe('reservada')
    await conferirChamadas({ 'revisor de ato': 1 })
  })

  it('fila global de CLI entre capítulo e revisão de ato (sem sobreposição mesmo no mesmo livro)', async () => {
    const livro = await criarLivroNovo()
    await reiniciarFakes(fakes, {
      'claude:escritor': [{ texto: TEXTO_P02, esperaMs: 1_000 }],
      'claude:auditor factual': [{ json: parecerPass, esperaMs: 300 }],
      'claude:auditor de voz': [{ json: { chapterId: 'P02', verdict: 'pass', findings: [], resolutions: [] } }],
      'claude:revisor de ato': [{ texto: PARECER, esperaMs: 700 }],
    })

    const cap = await post('/plot/capitulos', { livro: livro.id, capitulo: 'P02' })
    expect(cap.status).toBe(202)
    await esperarChamadaCount('escritor', 1)

    // Dispara revisão de ato no mesmo livro enquanto o escritor do capítulo está rodando.
    const rev = await post('/plot/revisoes-de-ato', { livro: livro.id, ato: 'ato1' })
    expect(rev.status).toBe(202)

    await Promise.all([
      esperarRunEstado(cap.corpo.sessaoId, 'esperando_autor'),
      esperarRunEstado(rev.corpo.sessaoId, 'concluido'),
    ])

    await conferirChamadas({ escritor: 1, 'auditor factual': 1, 'auditor de voz': 1, 'revisor de ato': 1 })
    const brutos = await lerEventosBrutosDasFakes()
    // Sem sobreposição: todo `inicio` é imediatamente fechado por um `fim` do mesmo papel antes do próximo `inicio`.
    expect(brutos.map((e) => e.evento)).toEqual(['inicio', 'fim', 'inicio', 'fim', 'inicio', 'fim', 'inicio', 'fim'])
    expect(brutos[0]!.papel).toBe(brutos[1]!.papel)
    expect(brutos[2]!.papel).toBe(brutos[3]!.papel)
    expect(brutos[4]!.papel).toBe(brutos[5]!.papel)
    expect(brutos[6]!.papel).toBe(brutos[7]!.papel)
  })

  it('cancelamento durante execução (cancelOn) não grava parecer nem comita', async () => {
    const livro = await criarLivroNovo()
    await reiniciarFakes(fakes, {
      'claude:revisor de ato': [{ texto: PARECER, esperaMs: 1_500 }],
    })

    const ini = await post('/plot/revisoes-de-ato', { livro: livro.id, ato: 'ato1' })
    expect(ini.status).toBe(202)
    await esperarChamadaCount('revisor de ato', 1)

    const canc = await post(`/plot/runs/${ini.corpo.sessaoId}/cancelar`)
    expect(canc).toMatchObject({ status: 200, corpo: { cancelada: true, estado: 'cancelado' } })
    await dormir(2_000)

    expect((await get(`/plot/runs/${ini.corpo.sessaoId}`)).corpo.estado).toBe('cancelado')
    await expect(readFile(join(livro.pasta, 'pareceres/atos/ato1.md'), 'utf-8')).rejects.toMatchObject({ code: 'ENOENT' })
    expect(livro.git('status', '--porcelain').trim()).toBe('')
    await conferirChamadas({ 'revisor de ato': 1 })
  })

  it('retomada sem pagar de novo recibo válido, sem reaproveitar inválidos e portão 409', async () => {
    // 1. Recibo válido já pago antes de falha no gravar -> retomar conclui sem chamar agy de novo.
    const livro1 = await criarLivroNovo()
    await mkdir(join(livro1.pasta, 'pareceres/atos/ato1.md'), { recursive: true })
    await reiniciarFakes(fakes, { 'claude:revisor de ato': [{ texto: PARECER }] })

    const r1 = await post('/plot/revisoes-de-ato', { livro: livro1.id, ato: 'ato1' })
    await esperarRunEstado(r1.corpo.sessaoId, 'falhou')
    await conferirChamadas({ 'revisor de ato': 1 })

    await rm(join(livro1.pasta, 'pareceres/atos/ato1.md'), { recursive: true, force: true })
    const ret1 = await post(`/plot/runs/${r1.corpo.sessaoId}/retomar`)
    expect(ret1.status).toBe(202)
    const fim1 = await esperarRunEstado(r1.corpo.sessaoId, 'concluido')
    expect(fim1.resultado).toMatchObject({ resultado: 'concluido', arquivo: 'pareceres/atos/ato1.md' })
    await conferirChamadas({ 'revisor de ato': 1 })

    // 1b. Mesmo se o estado ainda estivesse em `revisar` (queda antes do checkpoint `salvar-revisado`),
    // o recibo válido em `plot_recibos` evita pagar o agy de novo.
    const livro1b = await criarLivroNovo()
    await mkdir(join(livro1b.pasta, 'pareceres/atos/ato1.md'), { recursive: true })
    await reiniciarFakes(fakes, { 'claude:revisor de ato': [{ texto: PARECER }] })
    const r1b = await post('/plot/revisoes-de-ato', { livro: livro1b.id, ato: 'ato1' })
    await esperarRunEstado(r1b.corpo.sessaoId, 'falhou')
    await conferirChamadas({ 'revisor de ato': 1 })
    const antes1b = await clienteDoBanco().execute({ sql: 'SELECT payload FROM plot_runs WHERE sessao_id = ?', args: [r1b.corpo.sessaoId] })
    const payload1b = JSON.parse(String(antes1b.rows[0]!.payload)) as Record<string, unknown>
    payload1b.fase = 'revisar'
    delete payload1b.revisado
    await clienteDoBanco().execute({
      sql: 'UPDATE plot_runs SET payload = ? WHERE sessao_id = ?',
      args: [JSON.stringify(payload1b), r1b.corpo.sessaoId],
    })
    await rm(join(livro1b.pasta, 'pareceres/atos/ato1.md'), { recursive: true, force: true })
    const ret1b = await post(`/plot/runs/${r1b.corpo.sessaoId}/retomar`)
    expect(ret1b.status).toBe(202)
    const fim1b = await esperarRunEstado(r1b.corpo.sessaoId, 'concluido')
    expect(fim1b.resultado).toMatchObject({ resultado: 'concluido', arquivo: 'pareceres/atos/ato1.md' })
    await conferirChamadas({ 'revisor de ato': 1 })

    // 2. Duas respostas inválidas -> falha -> portão 409 com outra revisão ativa -> retomar paga nova e ignora inválidas.
    const livro2 = await criarLivroNovo()
    await reiniciarFakes(fakes, {
      'claude:revisor de ato': [{ texto: PARECER_FALSO }, { texto: PARECER_FALSO }, { texto: PARECER, esperaMs: 800 }],
    })
    const r2 = await post('/plot/revisoes-de-ato', { livro: livro2.id, ato: 'ato1' })
    await esperarRunEstado(r2.corpo.sessaoId, 'falhou')
    await conferirChamadas({ 'revisor de ato': 2 })

    const ocupante = await post('/plot/revisoes-de-ato', { livro: livro2.id, ato: 'ato1' })
    expect(ocupante.status).toBe(202)
    const bloq409 = await post(`/plot/runs/${r2.corpo.sessaoId}/retomar`)
    expect(bloq409.status).toBe(409)
    expect(bloq409.corpo.mensagem).toContain('já tem uma revisão de ato em andamento')

    await post(`/plot/runs/${ocupante.corpo.sessaoId}/cancelar`)
    await esperarRunEstado(ocupante.corpo.sessaoId, 'cancelado')

    await reiniciarFakes(fakes, { 'claude:revisor de ato': [{ texto: PARECER }] })
    const ret2 = await post(`/plot/runs/${r2.corpo.sessaoId}/retomar`)
    expect(ret2.status).toBe(202)
    const fim2 = await esperarRunEstado(r2.corpo.sessaoId, 'concluido')
    expect(fim2.resultado).toMatchObject({ resultado: 'concluido', arquivo: 'pareceres/atos/ato1.md' })
    await conferirChamadas({ 'revisor de ato': 1 })
  }, 60_000)

  it('B: retomar revisão cancelada com payload.fase concluido restaura estado concluido e não trava o livro', async () => {
    const livro = await criarLivroNovo()
    await reiniciarFakes(fakes, { 'claude:revisor de ato': [{ texto: PARECER }] })
    const r = await post('/plot/revisoes-de-ato', { livro: livro.id, ato: 'ato1' })
    await esperarRunEstado(r.corpo.sessaoId, 'concluido')

    await clienteDoBanco().execute({
      sql: `UPDATE plot_runs SET estado = 'cancelado' WHERE sessao_id = ?`,
      args: [r.corpo.sessaoId],
    })
    const ret = await post(`/plot/runs/${r.corpo.sessaoId}/retomar`)
    expect(ret.status).toBe(202)
    const final = await esperarRunEstado(r.corpo.sessaoId, 'concluido', 15_000)
    expect(final.resultado).toMatchObject({ resultado: 'concluido', arquivo: 'pareceres/atos/ato1.md' })

    const nova = await post('/plot/revisoes-de-ato', { livro: livro.id, ato: 'ato2' })
    expect(nova.status).toBe(202)
    await post(`/plot/runs/${nova.corpo.sessaoId}/cancelar`)
    await esperarRunEstado(nova.corpo.sessaoId, 'cancelado')
    await conferirChamadas({ 'revisor de ato': 1 })
  })
})
