// Testes de integração do novo fluxo simplificado: capítulo inteiro numa chamada com --session-id,
// injeção direta de planejamento/batidas/<CAP>.md, retomada via --resume --fork-session em base formal
// e reescrita/expansão, retry seguro com UUID novo, modo soEscrita e teto duro de achados de voz.
import { fileURLToPath } from 'node:url'
import { execFileSync, spawn, type ChildProcess } from 'node:child_process'
import { mkdir, open, readFile, rm, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { setTimeout as dormir } from 'node:timers/promises'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { pastaDeDados } from '../../src/config'
import { instalarClisFalsas } from '../helpers/fake'
import { pastaTemp } from '../helpers/tmp'
import { contar, esperarConexaoInngest, lerChamadas, reiniciarFakes } from './helpers'
import { exigirAmbienteDeTesteLimpo } from './guarda-integracao'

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
  const log = await open(join(logs, 'app.log'), 'a')
  app.stdout?.on('data', (b: Buffer) => { void log.appendFile(b).catch(() => {}) })
  app.stderr?.on('data', (b: Buffer) => { void log.appendFile(b).catch(() => {}) })
  app.once('exit', () => { void log.close().catch(() => {}) })
  await esperarHttp(`${APP}/plot/saude`)
  await esperarConexaoInngest(APP)
}

async function post(rota: string, corpo: unknown) {
  const r = await fetch(`${APP}${rota}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(corpo),
  })
  return { status: r.status, corpo: (await r.json()) as Record<string, any> }
}

async function get(rota: string) {
  const r = await fetch(`${APP}${rota}`)
  return { status: r.status, corpo: (await r.json()) as Record<string, any> }
}

async function esperarRunEstado(runId: string, alvo: string, timeoutMs = 45_000): Promise<Record<string, any>> {
  const inicio = Date.now()
  let ultimo: Record<string, any> | undefined
  while (Date.now() - inicio < timeoutMs) {
    const r = await get(`/plot/runs/${runId}`)
    if (r.status === 200) {
      ultimo = r.corpo
      if (r.corpo.estado === alvo) return r.corpo
      if (r.corpo.estado === 'falhou' && alvo !== 'falhou') {
        throw new Error(`run ${runId} falhou inesperadamente: ${JSON.stringify(r.corpo)}`)
      }
    }
    await dormir(150)
  }
  throw new Error(`run ${runId} não atingiu ${alvo}; último: ${JSON.stringify(ultimo)}`)
}

async function criarLivroComBatidas(opcoes: { batidasP02?: string; planoP02?: string } = {}) {
  seqLivro++
  const id = `livro-sessao-${seqLivro}`
  const pasta = join(livros, id)
  const escrever = async (relativo: string, texto: string) => {
    await mkdir(dirname(join(pasta, relativo)), { recursive: true })
    await writeFile(join(pasta, relativo), texto)
  }
  const caps = [
    { id: 'P01', order: 1 },
    { id: 'P02', order: 2 },
    { id: 'P03', order: 3 },
  ].map((c) => ({
    id: c.id,
    order: c.order,
    title: `Titulo ${c.id}`,
    pov: 'Remi',
    wordRange: { min: 15, max: 500 },
    sceneIds: [`S${c.order}A`, `S${c.order}B`],
    plan: [{ path: 'planejamento/MAPA.md', section: `### Capítulo 0${c.order} (${c.id})` }],
    voiceRefs: [{ path: 'VOZ.md' }],
    reviewRefs: [{ path: 'voz/VIGILANCIA.md' }],
    outputPath: `manuscrito/${c.id}.md`,
  }))
  await escrever('livro.json', JSON.stringify({ language: 'pt-BR', titulosDeVozSoParaRevisao: ['Checagem entre cenas'], chapters: caps }))
  await escrever('VOZ.md', '# Voz\n\nVOZ-DO-TESTE: frases secas.\n\n### Checagem entre cenas\n\nPara quem avalia: checar lista longa.\n')
  await escrever('voz/VIGILANCIA.md', '# Lista de vigilância: Teste\n\nNa revisão procurar muletas.\n')
  await escrever('CANON.md', '# Canon\n\nCANON-DO-TESTE: o cais fica na doca nove.\n')
  await escrever(
    'planejamento/MAPA.md',
    [
      '# Mapa',
      '### Capítulo 01 (P01)',
      'S1A e S1B.',
      '### Capítulo 02 (P02)',
      opcoes.planoP02 ?? 'S2A e S2B no cais norte.',
      '### Capítulo 03 (P03)',
      'PROXIMO-CAPITULO-P03-NAO-VAZAR.',
    ].join('\n\n') + '\n',
  )
  await escrever('manuscrito/P01.md', 'FINAL-DE-P01: a porta fechou sem barulho.\n')
  if (opcoes.batidasP02) {
    await escrever('planejamento/batidas/P02.md', opcoes.batidasP02)
  }
  const git = (...args: string[]) =>
    execFileSync('git', ['-c', 'user.name=teste', '-c', 'user.email=teste@localhost', ...args], { cwd: pasta, stdio: 'pipe' }).toString()
  git('init', '-q', '-b', 'main')
  git('add', '-A')
  git('commit', '-q', '-m', 'base')
  return { id, pasta }
}

const parecerFactualPass = {
  chapterId: 'P02',
  verdict: 'pass',
  findings: [],
  resolutions: [],
  sceneCoverage: [
    { id: 'S2A', covered: true },
    { id: 'S2B', covered: true },
  ],
}

const parecerVozPass = {
  chapterId: 'P02',
  verdict: 'pass',
  findings: [],
  resolutions: [],
}

const PROSA_P02 = [
  'Remi encostou a pasta parda no vidro da guarita e puxou a folha branca antes de Lior virar a página.',
  'Na doca nove, o cabo estalou sobre a água antes do apito das seis horas.',
].join('\n\n')

beforeAll(async () => {
  await exigirAmbienteDeTesteLimpo()
  raiz = await pastaTemp('inngest-sessao-batidas')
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

describe('Capítulo inteiro em --session-id, batidas do livro, --fork-session e modo soEscrita', () => {
  it('(a) escreve capítulo inteiro com --session-id, injeta batidas, omite P03/vigilância e usa opus-medium na voz', async () => {
    const batidasMd = '## Batidas P02\n\n1. **Guarita.** Pasta parda no vidro.\n2. **Cais.** Cabo estala antes do apito.'
    const livro = await criarLivroComBatidas({ batidasP02: batidasMd })
    await reiniciarFakes(fakes, {
      'claude:escritor': [{ texto: PROSA_P02 }],
      'claude:auditor factual': [{ json: parecerFactualPass }],
      'claude:auditor de voz': [{ json: parecerVozPass }],
    })

    const ini = await post('/plot/capitulos', { livro: livro.id, capitulo: 'P02', modo: 'autonomo' })
    expect(ini.status).toBe(202)
    const fim = await esperarRunEstado(ini.corpo.runId, 'concluido')
    expect(fim.resultado).toMatchObject({ decisao: 'aceitar', promovidoAutomaticamente: true, arquivo: 'manuscrito/P02.md' })

    const chamadas = await lerChamadas(fakes)
    expect(chamadas.some((c) => c.cli === 'agy')).toBe(false)
    expect(contar(chamadas, 'escritor')).toBe(1)
    expect(contar(chamadas, 'auditor factual')).toBe(1)
    expect(contar(chamadas, 'auditor de voz')).toBe(1)

    const esc = chamadas.find((c) => c.papel === 'escritor')!
    expect(esc.sessionId).toBeTruthy()
    expect(esc.resumeSessionId).toBeUndefined()
    expect(esc.temSystemPrompt).toBe(true)
    expect(esc.usuario).toContain('/dossie.md')
    const nucleoEsc = await readFile(join(esc.cwd!, 'dossie.md'), 'utf-8')
    expect(nucleoEsc).toContain('# Batidas do capítulo: planejamento/batidas/P02.md')
    expect(nucleoEsc).toContain('Pasta parda no vidro.')
    expect(nucleoEsc).not.toContain('PROXIMO-CAPITULO-P03-NAO-VAZAR')
    expect(nucleoEsc).not.toContain('Na revisão procurar muletas')
    expect(nucleoEsc).not.toContain('Para quem avalia: checar lista longa')

    const fact = chamadas.find((c) => c.papel === 'auditor factual')!
    expect(fact.args).toContain('sonnet')
    expect(fact.args).toContain('medium')
    expect(fact.usuario).toContain('# Batidas do capítulo: planejamento/batidas/P02.md')

    const voz = chamadas.find((c) => c.papel === 'auditor de voz')!
    expect(voz.args).toContain('opus')
    expect(voz.args).toContain('medium')
    expect(voz.usuario).toContain('Na revisão procurar muletas')
    expect(voz.usuario).not.toContain('# Batidas do capítulo:')
  }, 60_000)

  it('(b) correção formal usa --resume --fork-session --session-id e cai em fallback stateless em sessao_ausente', async () => {
    const livro = await criarLivroComBatidas()
    const comDefeito = PROSA_P02.replace('vidro da guarita e', 'vidro da guarita; e')
    await reiniciarFakes(fakes, {
      'claude:escritor': [
        { texto: comDefeito },
        { tipo: 'sessao_ausente' },
        { texto: PROSA_P02 },
      ],
      'claude:auditor factual': [{ json: parecerFactualPass }],
      'claude:auditor de voz': [{ json: parecerVozPass }],
    })

    const ini = await post('/plot/capitulos', { livro: livro.id, capitulo: 'P02', modo: 'autonomo' })
    const fim = await esperarRunEstado(ini.corpo.runId, 'concluido')
    expect(fim.resultado).toMatchObject({ decisao: 'aceitar', promovidoAutomaticamente: true })

    const escritas = (await lerChamadas(fakes)).filter((c) => c.papel === 'escritor')
    expect(escritas).toHaveLength(3)
    // Chamada 1: tentou --resume <sid0> --fork-session --session-id <sid1> sem reenviar --system-prompt
    expect(escritas[1]!.resumeSessionId).toBe(escritas[0]!.sessionId)
    expect(escritas[1]!.forkSession).toBe(true)
    expect(escritas[1]!.sessionId).toBeTruthy()
    expect(escritas[1]!.sessionId).not.toBe(escritas[0]!.sessionId)
    expect(escritas[1]!.temSystemPrompt).toBe(false)
    expect(escritas[1]!.usuario).toContain('# Base formal violada')
    expect(escritas[1]!.usuario).not.toContain('CANON-DO-TESTE')
    // Chamada 2: fallback stateless completo
    expect(escritas[2]!.resumeSessionId).toBeUndefined()
    expect(escritas[2]!.sessionId).toBeUndefined()
    expect(escritas[2]!.temSystemPrompt).toBe(true)
    expect(escritas[2]!.usuario).toContain('/rascunho.md')
    expect(escritas[2]!.usuario).toContain('# Base formal violada')
  }, 60_000)

  it('(c) tentativa nova após falha na escrita usa UUID novo e evita "Session ID already in use"', async () => {
    const livro = await criarLivroComBatidas()
    await reiniciarFakes(fakes, {
      'claude:escritor': [{ tipo: 'erro' }, { texto: PROSA_P02 }],
      'claude:auditor factual': [{ json: parecerFactualPass }],
      'claude:auditor de voz': [{ json: parecerVozPass }],
    })

    const ini = await post('/plot/capitulos', { livro: livro.id, capitulo: 'P02', modo: 'autonomo' })
    await esperarRunEstado(ini.corpo.runId, 'falhou')
    const ret = await post(`/plot/runs/${ini.corpo.runId}/retomar`, {})
    expect(ret.status).toBe(202)
    const fim = await esperarRunEstado(ini.corpo.runId, 'concluido')
    expect(fim.resultado).toMatchObject({ decisao: 'aceitar', promovidoAutomaticamente: true })

    const escritas = (await lerChamadas(fakes)).filter((c) => c.papel === 'escritor')
    expect(escritas).toHaveLength(2)
    expect(escritas[0]!.sessionId).toBeTruthy()
    expect(escritas[1]!.sessionId).toBeTruthy()
    expect(escritas[1]!.sessionId).not.toBe(escritas[0]!.sessionId)
  }, 60_000)

  it('(d) modo soEscrita: true para logo após gravar rodada-00.md sem chamar auditores, revisor ou registrador', async () => {
    const livro = await criarLivroComBatidas()
    await reiniciarFakes(fakes, {
      'claude:escritor': [{ texto: PROSA_P02 }],
    })

    const ini = await post('/plot/capitulos', { livro: livro.id, capitulo: 'P02', modo: 'supervisionado', soEscrita: true })
    expect(ini.status).toBe(202)
    const fim = await esperarRunEstado(ini.corpo.runId, 'concluido')
    expect(fim.resultado).toMatchObject({
      decisao: 'so_escrita',
      arquivo: 'rascunhos/P02/rodada-00.md',
    })

    const chamadas = await lerChamadas(fakes)
    expect(chamadas.map((c) => c.papel)).toEqual(['escritor'])
    expect(await readFile(join(livro.pasta, 'rascunhos/P02/rodada-00.md'), 'utf-8')).toBe(PROSA_P02)
  }, 60_000)

  it('(e) teto rígido em código limita Auditor de voz a 6 required + 2 optional no ciclo', async () => {
    const livro = await criarLivroComBatidas()
    const trechosUnicos = [
      'pasta parda',
      'vidro da guarita',
      'folha branca',
      'antes de Lior',
      'virar a página',
      'Na doca nove',
      'o cabo estalou',
      'sobre a água',
      'antes do apito',
      'das seis horas',
      'encostou a',
    ]
    const noveVoz = [
      ...Array.from({ length: 8 }, (_, i) => ({
        id: `V-0${i + 1}`,
        severity: 'required',
        basis: 'initial',
        evidence: { kind: 'candidate', quote: trechosUnicos[i]! },
        issue: `voz-${i + 1}`,
        instruction: `ajuste-${i + 1}`,
      })),
      ...Array.from({ length: 3 }, (_, i) => ({
        id: `V-1${i}`,
        severity: 'optional',
        basis: 'initial',
        evidence: { kind: 'candidate', quote: trechosUnicos[8 + i]! },
        issue: `opt-${i}`,
        instruction: 'opcional',
      })),
    ]
    await reiniciarFakes(fakes, {
      'claude:escritor': [{ texto: PROSA_P02 }],
      'claude:auditor factual': [{ json: parecerFactualPass }],
      'claude:auditor de voz': [
        { json: { chapterId: 'P02', verdict: 'revise', findings: noveVoz, resolutions: [] } },
      ],
      'claude:revisor': [
        {
          json: {
            edicoes: [],
            blockers: ['V-01: manter', 'V-02: manter', 'V-03: manter', 'V-04: manter', 'V-05: manter', 'V-06: manter'],
          },
        },
      ],
    })

    const ini = await post('/plot/capitulos', { livro: livro.id, capitulo: 'P02', modo: 'supervisionado' })
    const espera = await esperarRunEstado(ini.corpo.runId, 'esperando_autor')
    expect(espera.estado).toBe('esperando_autor')
    const parecer01 = JSON.parse(await readFile(join(livro.pasta, 'pareceres/P02/rodada-01.json'), 'utf-8')) as {
      findings: Array<{ severity: string }>
    }
    expect(parecer01.findings.filter((f) => f.severity === 'required')).toHaveLength(6)
    expect(parecer01.findings.filter((f) => f.severity === 'optional')).toHaveLength(2)
  }, 60_000)

  it('(f) escritor-agente escreve rascunho.md sem frontmatter e só a prosa vai à base formal, auditores e revisor', async () => {
    const livro = await criarLivroComBatidas()
    const prosaRevisada = PROSA_P02.replace('a folha branca', 'o caderno aberto')
    await reiniciarFakes(fakes, {
      'claude:escritor': [{ texto: PROSA_P02 }],
      'claude:auditor factual': [{ json: parecerFactualPass }],
      'claude:auditor de voz': [
        {
          json: {
            chapterId: 'P02',
            verdict: 'revise',
            findings: [
              {
                id: 'V-01',
                severity: 'required',
                basis: 'initial',
                category: 'recitacao',
                evidence: { kind: 'candidate', quote: 'puxou a folha branca' },
                issue: 'trocar folha por caderno',
                instruction: 'Troque "a folha branca" por "o caderno aberto".',
              },
            ],
            resolutions: [],
          },
        },
        {
          json: {
            chapterId: 'P02',
            verdict: 'pass',
            findings: [],
            resolutions: [{ findingId: 'V-01', status: 'resolved' }],
            changedSpanChecks: [{ spanId: 'T001', status: 'finding', findingId: 'V-01' }],
          },
        },
      ],
      'claude:revisor': [
        {
          json: {
            edicoes: [{ findingId: 'V-01', antes: 'puxou a folha branca', depois: 'puxou o caderno aberto' }],
            blockers: [],
          },
        },
      ],
    })

    const ini = await post('/plot/capitulos', { livro: livro.id, capitulo: 'P02', modo: 'autonomo' })
    expect(ini.status).toBe(202)
    const fim = await esperarRunEstado(ini.corpo.runId, 'concluido')
    expect(fim.resultado).toMatchObject({ decisao: 'aceitar', promovidoAutomaticamente: true })
    // Contagem de palavras conta só a prosa do arquivo
    expect(fim.resultado.palavras).toBe(prosaRevisada.trim().split(/\s+/u).length)

    // Apenas 1 chamada de escritor, sem correção formal
    const chamadas = await lerChamadas(fakes)
    expect(contar(chamadas, 'escritor')).toBe(1)

    // Sem camada-zero-00.md (Passo 1: sem frontmatter); rodada-00.md tem a prosa do arquivo
    await expect(readFile(join(livro.pasta, 'rascunhos/P02/camada-zero-00.md'), 'utf-8')).rejects.toThrow()
    expect(await readFile(join(livro.pasta, 'rascunhos/P02/rodada-00.md'), 'utf-8')).toBe(PROSA_P02)

    // Auditores e revisor receberam só a prosa, sem terceiro-tempo nem calculo: |
    for (const c of chamadas.filter((x) => x.papel !== 'escritor')) {
      expect(c.usuario).not.toContain('terceiro-tempo:')
      expect(c.usuario).not.toContain('calculo: |')
    }
    // Revisor recebeu # VOZ sem os exemplos genéricos ("Lia tirou a chave")
    const rev = chamadas.find((c) => c.papel === 'revisor')!
    expect(rev.usuario).not.toContain('Lia tirou a chave')
    // O núcleo do escritor (dossie.md) traz # VOZ depois de # CANON, sem "Lia tirou a chave"
    const esc = chamadas.find((c) => c.papel === 'escritor')!
    expect(esc.usuario).toContain('/dossie.md')
    const nucleoEsc = await readFile(join(esc.cwd!, 'dossie.md'), 'utf-8')
    expect(nucleoEsc).not.toContain('Lia tirou a chave')
    expect(nucleoEsc.indexOf('# VOZ')).toBeGreaterThan(nucleoEsc.indexOf('# CANON'))
  }, 60_000)

  it('(g) M8: escritor usa --effort high por padrão; soEscrita aceita esforcoEscritor medium/high para prova cega', async () => {
    const livro = await criarLivroComBatidas()
    await reiniciarFakes(fakes, {
      'claude:escritor': [{ texto: PROSA_P02 }, { texto: PROSA_P02 }],
    })

    const recusado = await post('/plot/capitulos', { livro: livro.id, capitulo: 'P02', esforcoEscritor: 'medium' })
    expect(recusado.status).toBe(400)

    const medio = await post('/plot/capitulos', {
      livro: livro.id,
      capitulo: 'P02',
      modo: 'supervisionado',
      soEscrita: true,
      esforcoEscritor: 'medium',
    })
    expect(medio.status).toBe(202)
    await esperarRunEstado(medio.corpo.runId, 'concluido')

    const alto = await post('/plot/capitulos', {
      livro: livro.id,
      capitulo: 'P02',
      modo: 'supervisionado',
      soEscrita: true,
    })
    expect(alto.status).toBe(202)
    await esperarRunEstado(alto.corpo.runId, 'concluido')

    const chamadas = await lerChamadas(fakes)
    expect(chamadas).toHaveLength(2)
    const esforcoDe = (args: string[]) => args[args.indexOf('--effort') + 1]
    expect(esforcoDe(chamadas[0]!.args)).toBe('medium')
    expect(esforcoDe(chamadas[1]!.args)).toBe('high')
  }, 60_000)
})
