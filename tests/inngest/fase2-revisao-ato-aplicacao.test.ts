// Fase 2 (livro inteiro): testes de integração da aplicação automática de pareceres de ato/livro,
// portão final com releitura (teto 2 voltas), guarda de continuidade retroativa e limpeza de payload.erro na retomada.
// Somente CLIs falsas e livros temporários em /tmp, com contagem exata de chamadas por papel.
import { fileURLToPath } from 'node:url'
import { execFileSync, spawn, type ChildProcess } from 'node:child_process'
import { mkdir, open, readFile, rm, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { setTimeout as dormir } from 'node:timers/promises'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { pastaDeDados } from '../../src/config'
import { exigirAmbienteDeTesteLimpo } from './guarda-integracao'
import { instalarClisFalsas } from '../helpers/fake'
import { pastaTemp } from '../helpers/tmp'
import { secaoDimensoes } from '../helpers/dimensoes'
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

const P01_TEXTO = [
  'Remi chegou ao cais com o casaco azul dobrado no braço e conferiu a prancheta da doca nove antes que o vento frio virasse o papel molhado.',
  'No galpão norte, Lior riu baixo enquanto ajustava a lanterna de óleo e anotava o peso exato das caixas verdes que subiam do barco.',
  'Quando o portão rangeu pela terceira vez, os dois homens perceberam que o inspetor da manhã já tinha cruzado o pátio vazio.',
].join('\n\n')

const P02_TEXTO = [
  'Na manhã seguinte, Remi encontrou a janela de carga aberta e contou os volumes duas vezes antes de chamar alguém no cais da doca nove.',
  'Lior esperava junto ao portão com a mochila no ombro e olhava o relógio da torre cinzenta como quem já sabia da mudança de turno.',
  'Quando o guindaste parou no meio do pátio, choveu forte sobre o telhado de zinco e o turno inteiro silenciou ao mesmo tempo.',
].join('\n\n')

async function criarLivroComDoisCapitulos(opcoes: { comContinuidadeFato?: boolean } = {}) {
  seqLivro++
  const id = `livro-ato-f2-${seqLivro}`
  const pasta = join(livros, id)
  const escrever = async (rel: string, texto: string) => {
    await mkdir(dirname(join(pasta, rel)), { recursive: true })
    await writeFile(join(pasta, rel), texto)
  }
  const caps = [1, 2].map((n) => ({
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
  await escrever(
    'livro.json',
    JSON.stringify({
      language: 'pt-BR',
      chapters: caps,
      atos: [{ id: 'ato1', titulo: 'Primeiro Ato', ultimoCapitulo: 'P02' }],
    }),
  )
  await escrever('VOZ.md', '# Voz\n\nFrases diretas em primeira ou terceira pessoa.\n')
  await escrever('CANON.md', '# Canon\n\nA doca nove fica no cais norte.\n')
  await escrever('planejamento/CONCEPCAO.md', '# Concepção\n\nArco do cais.\n')
  await escrever(
    'planejamento/MAPA.md',
    '# Mapa\n\n### Capítulo 01 (P01)\n\nS1A e S1B.\n\n### Capítulo 02 (P02)\n\nS2A e S2B.\n',
  )
  await escrever('manuscrito/P01.md', `${P01_TEXTO}\n`)
  await escrever('manuscrito/P02.md', `${P02_TEXTO}\n`)

  if (opcoes.comContinuidadeFato) {
    await escrever(
      'continuidade.json',
      JSON.stringify(
        {
          versao: 1,
          capitulos: [
            {
              chapterId: 'P01',
              order: 1,
              continuity: {
                summary: 'P01',
                facts: [{ id: 'F-LANTERNA', statement: 'Lanterna acesa no galpão', status: 'active', quote: 'ajustava a lanterna de óleo' }],
                openThreads: [],
              },
            },
            {
              chapterId: 'P02',
              order: 2,
              continuity: {
                summary: 'P02',
                facts: [{ id: 'F-LANTERNA', statement: 'Lanterna apagada ao amanhecer', status: 'superseded', quote: 'encontrou a janela de carga aberta' }],
                openThreads: [],
              },
            },
          ],
        },
        null,
        2,
      ),
    )
  }

  const git = (...args: string[]) =>
    execFileSync('git', ['-c', 'user.name=teste', '-c', 'user.email=teste@localhost', ...args], { cwd: pasta, stdio: 'pipe' }).toString()
  git('init', '-q', '-b', 'main')
  git('add', '-A')
  git('commit', '-q', '-m', 'base')
  return { id, pasta, git }
}

const parecerAuditorPass = (chapterId: string, facts: unknown[] = [], resolutions: unknown[] = [], changedSpanChecks?: unknown[]) => ({
  chapterId,
  verdict: 'pass',
  findings: [],
  resolutions,
  sceneCoverage:
    chapterId === 'P01'
      ? [{ id: 'S1A', covered: true }, { id: 'S1B', covered: true }]
      : [{ id: 'S2A', covered: true }, { id: 'S2B', covered: true }],
  continuity: { summary: `resumo ${chapterId}`, facts, openThreads: [] },
  ...(changedSpanChecks ? { changedSpanChecks } : {}),
})

beforeAll(async () => {
  await exigirAmbienteDeTesteLimpo()
  raiz = await pastaTemp('inngest-livro-f2')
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

describe('Fase 2 (livro inteiro): aplicação de erros de ato/livro, portão final e limpeza de erro', () => {
  it('Cenário 1: ato parcial aplica só erro em P01, reaudita P01 integralmente, mantém P02 intacto e devolve risco/gosto', async () => {
    const livro = await criarLivroComDoisCapitulos()
    const parecerAto = [
      '## Veredito',
      'Um erro objetivo em P01 e observações leves em P02.',
      '',
      '## Macro',
      '### Continuidade',
      'Ajuste pontual necessário.',
      '',
      secaoDimensoes('olhava o relógio da torre cinzenta'),
      '## Micro',
      '### P01',
      '- **Capítulo:** P01',
      '- **Trecho:** "com o casaco azul dobrado no braço"',
      '- **Problema:** no cânone o casaco era verde-oliva',
      '- **Gravidade:** erro',
      '- **Sugestão:** troque azul por verde-oliva',
      '',
      '### P02',
      '- **Capítulo:** P02',
      '- **Trecho:** "olhava o relógio da torre cinzenta"',
      '- **Problema:** repetição de imagem de torre',
      '- **Gravidade:** risco',
      '- **Sugestão:** variar objeto',
      '',
      '- **Capítulo:** P02',
      '- **Trecho:** "choveu forte sobre o telhado"',
      '- **Problema:** preferência por chuva branda',
      '- **Gravidade:** gosto',
      '- **Sugestão:** trocar para garoa',
      '',
      '## Repetições entre capítulos',
      'Nenhuma relevante.',
      '',
      '## O que funciona e deve ser preservado',
      'Ritmo do galpão.',
    ].join('\n')

    await reiniciarFakes(fakes, {
      'claude:revisor de ato': [{ texto: parecerAto }],
      'claude:revisor': [
        {
          json: {
            edicoes: [
              {
                findingId: 'ATO-ato1-v1-01',
                antes: 'com o casaco azul dobrado no braço',
                depois: 'com o casaco verde-oliva dobrado no braço',
              },
            ],
            blockers: [],
          },
        },
        // O risco de P02 pede material de outro capítulo: o revisor bloqueia, e o risco segue ao autor sem travar o ato.
        { json: { edicoes: [], blockers: ['ATO-ato1-v1-02: a sugestão pede mudar a imagem em outro capítulo'] } },
      ],
      'claude:auditor': [
        {
          json: parecerAuditorPass(
            'P01',
            [],
            [{ findingId: 'ATO-ato1-v1-01', status: 'resolved' }],
            [{ spanId: 'T001', status: 'finding', findingId: 'ATO-ato1-v1-01' }],
          ),
        },
      ],
    })

    const inicio = await post('/plot/revisoes-de-ato', { livro: livro.id, ato: 'ato1', aplicar: true })
    expect(inicio.status).toBe(202)
    const final = await esperarRunEstado(inicio.corpo.runId, 'concluido')

    expect(final.resultado).toMatchObject({
      resultado: 'concluido',
      ato: 'ato1',
      aprovadoLimpo: true,
      voltas: 1,
      errosEncontrados: 1,
      errosAplicados: 1,
      pendencias: [],
    })
    expect(final.resultado.capitulosCorrigidos).toHaveLength(1)
    expect(final.resultado.capitulosCorrigidos[0]).toMatchObject({ capitulo: 'P01', arquivo: 'manuscrito/P01.md', errosResolvidos: 1 })
    expect(final.resultado.riscosEGostos).toHaveLength(2)

    expect(await readFile(join(livro.pasta, 'manuscrito/P01.md'), 'utf-8')).toContain('com o casaco verde-oliva dobrado no braço')
    expect(await readFile(join(livro.pasta, 'manuscrito/P02.md'), 'utf-8')).toBe(`${P02_TEXTO}\n`)
    // O último commit é a marca de ato revisado (achado 6); o anterior, a correção aplicada.
    expect(livro.git('log', '-1', '--pretty=%s').trim()).toBe('Ato ato1 revisado e corrigido')
    expect(livro.git('log', '-1', '--skip=1', '--pretty=%s').trim()).toBe('Aplica revisão de ato ato1 no capítulo P01: Titulo P01')

    const chamadas = await lerChamadas(fakes)
    expect(contar(chamadas, 'revisor de ato')).toBe(1)
    // P01 (erro) e P02 (risco, bloqueado pelo revisor): duas chamadas ao revisor, uma reauditoria só, a de P01.
    expect(contar(chamadas, 'revisor')).toBe(2)
    expect(contar(chamadas, 'auditor')).toBe(1)
    expect(contar(chamadas, 'escritor')).toBe(0)
    expect(chamadas.find((c) => c.papel === 'auditor')?.usuario).toContain('Releia o candidato inteiro do começo ao fim')
  })

  it('Cenário 2: portão final (livro) corrige erro na volta 1, relê na volta 2 e fecha limpo sem achados', async () => {
    const livro = await criarLivroComDoisCapitulos()
    const parecerV1 = [
      '## Veredito',
      'Um erro no P02.',
      '## Macro',
      'Ritmo estável.',
      secaoDimensoes('olhava o relógio da torre cinzenta'),
      '## Micro',
      '### P02',
      '- **Capítulo:** P02',
      '- **Trecho:** "abriu a janela"',
      '- **Problema:** erro de teste',
      '- **Gravidade:** erro',
      '- **Sugestão:** trocar',
    ]
      .join('\n')
      .replace('abriu a janela', 'encontrou a janela de carga aberta')

    const parecerV2Limpo = [
      '## Veredito',
      'Livro aprovado sem erros.',
      '## Macro',
      'Arco fechado.',
      secaoDimensoes('olhava o relógio da torre cinzenta'),
      '## Micro',
      'Nenhum achado.',
      '## O que funciona e deve ser preservado',
      'Tudo coerente.',
    ].join('\n')

    await reiniciarFakes(fakes, {
      'claude:revisor de ato': [{ texto: parecerV1 }, { texto: parecerV2Limpo }],
      'claude:revisor': [
        {
          json: {
            edicoes: [
              {
                findingId: 'ATO-livro-v1-01',
                antes: 'encontrou a janela de carga aberta',
                depois: 'encontrou a janela de carga fechada',
              },
            ],
            blockers: [],
          },
        },
      ],
      'claude:auditor': [
        {
          json: parecerAuditorPass(
            'P02',
            [],
            [{ findingId: 'ATO-livro-v1-01', status: 'resolved' }],
            [{ spanId: 'T001', status: 'finding', findingId: 'ATO-livro-v1-01' }],
          ),
        },
      ],
    })

    const inicio = await post('/plot/revisoes-de-ato', { livro: livro.id, ato: 'livro', aplicar: true })
    expect(inicio.status).toBe(202)
    const final = await esperarRunEstado(inicio.corpo.runId, 'concluido')

    expect(final.resultado).toMatchObject({
      resultado: 'concluido',
      ato: 'livro',
      aprovadoLimpo: true,
      voltas: 2,
      errosEncontrados: 1,
      errosAplicados: 1,
      pendencias: [],
    })
    expect(await readFile(join(livro.pasta, 'manuscrito/P02.md'), 'utf-8')).toContain('encontrou a janela de carga fechada')
    expect(await readFile(join(livro.pasta, 'pareceres/atos/livro-v2.md'), 'utf-8')).toContain('Nenhum achado.')

    const chamadas = await lerChamadas(fakes)
    expect(contar(chamadas, 'revisor de ato')).toBe(2)
    expect(contar(chamadas, 'revisor')).toBe(1)
    expect(contar(chamadas, 'auditor')).toBe(1)
    expect(contar(chamadas, 'escritor')).toBe(0)
    expect(chamadas.filter((c) => c.papel === 'revisor de ato')[1]!.usuario).toContain('Releitura após correções (volta 2)')
  })

  it('Cenário 3: portão final (livro) pausa em esperando_autor se ainda houver erro após teto de 2 voltas', async () => {
    const livro = await criarLivroComDoisCapitulos()
    const micro = (trecho: string, problema: string) =>
      [
        '## Veredito',
        'Ainda há erro.',
        '## Macro',
        'Revisar.',
        secaoDimensoes('olhava o relógio da torre cinzenta'),
        '## Micro',
        '### P02',
        '- **Capítulo:** P02',
        `- **Trecho:** "${trecho}"`,
        `- **Problema:** ${problema}`,
        '- **Gravidade:** erro',
        '- **Sugestão:** corrigir',
      ].join('\n')

    await reiniciarFakes(fakes, {
      'claude:revisor de ato': [
        { texto: micro('encontrou a janela de carga aberta', 'erro E1') },
        { texto: micro('encontrou a janela de carga fechada', 'erro E2') },
        { texto: micro('encontrou a janela de carga trancada', 'erro E3 persistente') },
      ],
      'claude:revisor': [
        {
          json: {
            edicoes: [{ findingId: 'ATO-livro-v1-01', antes: 'encontrou a janela de carga aberta', depois: 'encontrou a janela de carga fechada' }],
            blockers: [],
          },
        },
        {
          json: {
            edicoes: [{ findingId: 'ATO-livro-v2-01', antes: 'encontrou a janela de carga fechada', depois: 'encontrou a janela de carga trancada' }],
            blockers: [],
          },
        },
      ],
      'claude:auditor': [
        {
          json: parecerAuditorPass(
            'P02',
            [],
            [{ findingId: 'ATO-livro-v1-01', status: 'resolved' }],
            [{ spanId: 'T001', status: 'finding', findingId: 'ATO-livro-v1-01' }],
          ),
        },
        {
          json: parecerAuditorPass(
            'P02',
            [],
            [{ findingId: 'ATO-livro-v2-01', status: 'resolved' }],
            [{ spanId: 'T001', status: 'finding', findingId: 'ATO-livro-v2-01' }],
          ),
        },
      ],
    })

    const inicio = await post('/plot/revisoes-de-ato', { livro: livro.id, ato: 'livro', aplicar: true })
    const espera = await esperarRunEstado(inicio.corpo.runId, 'esperando_autor')

    expect(espera.espera).toMatchObject({
      ato: 'livro',
      voltas: 2,
      aprovadoLimpo: false,
    })
    expect(espera.espera.errosRestantes).toHaveLength(1)
    expect(espera.espera.errosRestantes[0]).toMatchObject({ problema: 'erro E3 persistente', gravidade: 'erro' })
    // Sem roteiro, o registrador falha nas duas voltas: o step que falha faz o Inngest reexecutar a função do começo
    // depois que a volta 1 já regravou o P02. A resposta memorizada da volta 1 não pode ser reconferida contra o texto
    // de agora (revisao-de-ato.ts, conferência dentro do step pago).
    expect(espera.avisos.some((a: string) => a.includes('o registrador da memória falhou'))).toBe(true)

    const chamadas = await lerChamadas(fakes)
    expect(contar(chamadas, 'revisor de ato')).toBe(3)
    expect(contar(chamadas, 'revisor')).toBe(2)
    expect(contar(chamadas, 'auditor')).toBe(2)
    expect(contar(chamadas, 'escritor')).toBe(0)
  })

  it('Cenário 4: bloqueia quebra de continuidade global em correção retroativa e limpa erro antigo após retomada', async () => {
    // Parte A: correção em P01 que tira a lanterna e omite F-LANTERNA (já usado como superseded em P02) não grava nem
    // corrompe P01. A correção tira o texto do fato: se ele continuasse no capítulo, o validador recusaria o parecer antes
    // da conferência global (continuidade item a item, segunda auditoria contra o Bun, achado 5a).
    const livroA = await criarLivroComDoisCapitulos({ comContinuidadeFato: true })
    const continuidadeAntes = await readFile(join(livroA.pasta, 'continuidade.json'), 'utf-8')
    const parecerP01 = [
      '## Veredito',
      'Erro em P01.',
      secaoDimensoes('olhava o relógio da torre cinzenta'),
      '## Micro',
      '### P01',
      '- **Capítulo:** P01',
      '- **Trecho:** "enquanto ajustava a lanterna de óleo"',
      '- **Problema:** não há lanterna no galpão pelo cânone',
      '- **Gravidade:** erro',
      '- **Sugestão:** tire a lanterna',
    ].join('\n')

    await reiniciarFakes(fakes, {
      'claude:revisor de ato': [{ texto: parecerP01 }],
      'claude:revisor': [
        {
          json: {
            edicoes: [{ findingId: 'ATO-ato1-v1-01', antes: 'enquanto ajustava a lanterna de óleo e anotava', depois: 'enquanto anotava' }],
            blockers: [],
          },
        },
      ],
      'claude:auditor': [
        {
          // Auditor omite F-LANTERNA -> ao conferir o acúmulo com P02, deve abortar antes de gravar! Traz outro fato, porque
          // zerar os fatos já é recusado pelo validador (achado 1 da auditoria contra o Bun) antes da conferência global.
          json: parecerAuditorPass(
            'P01',
            [{ id: 'F-CASACO', statement: 'Remi leva o casaco azul', status: 'active', quote: 'com o casaco azul dobrado no braço' }],
            [{ findingId: 'ATO-ato1-v1-01', status: 'resolved' }],
            [{ spanId: 'T001', status: 'finding', findingId: 'ATO-ato1-v1-01' }],
          ),
        },
      ],
    })

    const runA = await post('/plot/revisoes-de-ato', { livro: livroA.id, ato: 'ato1', aplicar: true })
    const esperaA = await esperarRunEstado(runA.corpo.runId, 'esperando_autor')
    expect(esperaA.espera.aprovadoLimpo).toBe(false)
    expect(esperaA.espera.pendencias[0].motivo).toMatch(/P02.*F-LANTERNA/)
    expect(await readFile(join(livroA.pasta, 'manuscrito/P01.md'), 'utf-8')).toBe(`${P01_TEXTO}\n`)
    expect(await readFile(join(livroA.pasta, 'continuidade.json'), 'utf-8')).toBe(continuidadeAntes)

    // Parte B: run de capítulo falha na 1ª tentativa (erro registrado), é retomada com sucesso e termina sem campo `erro`.
    const livroB = await criarLivroComDoisCapitulos()
    await rm(join(livroB.pasta, 'manuscrito/P02.md'))
    livroB.git('add', '-A')
    livroB.git('commit', '-q', '-m', 'remove P02 para escrita')

    await reiniciarFakes(fakes, {
      'claude:escritor': [{ texto: P02_TEXTO }],
      'claude:auditor factual': [
        { texto: 'não é json 1' },
        { texto: 'não é json 2' },
        { json: parecerAuditorPass('P02') },
      ],
      'claude:auditor de voz': [{ json: { chapterId: 'P02', verdict: 'pass', findings: [], resolutions: [] } }],
    })

    const runB = await post('/plot/capitulos', { livro: livroB.id, capitulo: 'P02', modo: 'autonomo' })
    const falhou = await esperarRunEstado(runB.corpo.runId, 'falhou')
    expect(typeof falhou.erro).toBe('string')
    expect(falhou.erro).toContain('auditor')

    const ret = await post(`/plot/runs/${runB.corpo.runId}/retomar`)
    expect(ret.status).toBe(202)
    const concluida = await esperarRunEstado(runB.corpo.runId, 'concluido')
    expect(concluida.estado).toBe('concluido')
    expect(concluida.erro).toBeUndefined()
    expect(concluida.resultado).toMatchObject({ decisao: 'aceitar', promovidoAutomaticamente: true })
  })
})
