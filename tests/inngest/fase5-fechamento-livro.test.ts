// Fase 5 (livro inteiro): prova ponta a ponta do fechamento ligado ao orquestrador `workflow livro`.
// Cenário 1: único POST /plot/livros escreve um livro de 4 capítulos e 2 atos do zero até
// manuscrito/LIVRO-COMPLETO.md e RELATORIO-FINAL.md sem intervenção, com contagem exata de chamadas
// por papel (incluindo o registrador no Sonnet).
import { fileURLToPath } from 'node:url'
import { execFileSync, spawn, type ChildProcess } from 'node:child_process'
import { existsSync } from 'node:fs'
import { access, mkdir, open, readFile, rm, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { setTimeout as dormir } from 'node:timers/promises'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { pastaDeDados } from '../../src/config'
import { secaoDimensoes } from '../helpers/dimensoes'
import { instalarClisFalsas } from '../helpers/fake'
import { pastaTemp } from '../helpers/tmp'
import { exigirAmbienteDeTesteLimpo } from './guarda-integracao'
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

async function esperarLivroEstado(
  livro: string,
  predicado: (estado: Record<string, any>) => boolean,
  timeoutMs = 90_000,
): Promise<Record<string, any>> {
  const inicio = Date.now()
  let ultimo: Record<string, any> | undefined
  while (Date.now() - inicio < timeoutMs) {
    const r = await get(`/plot/livros/${livro}`)
    if (r.status === 200) {
      ultimo = r.corpo
      if (predicado(r.corpo)) return r.corpo
      if (r.corpo.estado === 'falhou') {
        throw new Error(`livro ${livro} falhou inesperadamente: ${JSON.stringify(r.corpo)}`)
      }
    }
    await dormir(150)
  }
  throw new Error(`livro ${livro} não atingiu condição esperada; último estado: ${JSON.stringify(ultimo)}`)
}

function textoCapitulo(id: string): string {
  const palavrasBase =
    `${id} Remi caminhou pelo cais norte com o casaco azul dobrado no braço enquanto observava a lanterna no galpão de madeira ` +
    `e conferia a prancheta da doca nove antes que o vento frio mudasse o rumo do barco ancorado na maré baixa ` +
    `Lior esperava junto ao portão lateral com a mochila fechada e o relógio marcando o início exato do turno da noite`
  return `${palavrasBase}.\n\nSegundo parágrafo de ${id} com continuidade direta dos fatos no pátio vazio do porto.`
}

function auditorPass(chapterId: string, findings: unknown[] = []) {
  return {
    chapterId,
    verdict: 'pass',
    findings,
    resolutions: [],
    sceneCoverage: [
      { id: `${chapterId}A`, covered: true },
      { id: `${chapterId}B`, covered: true },
    ],
    continuity: {
      summary: `Resumo de ${chapterId}`,
      facts: [{ id: `F-${chapterId}`, statement: `Fato de ${chapterId}`, status: 'active', quote: `Segundo parágrafo de ${chapterId}` }],
      openThreads: [],
    },
  }
}

function auditorVozPass(chapterId: string, findings: unknown[] = [], extra: object = {}) {
  return {
    chapterId,
    verdict: 'pass',
    findings,
    resolutions: [],
    ...extra,
  }
}

function registradorDelta(chapterId: string, fatoNovo?: { id: string; statement: string; quote: string }) {
  return {
    summary: `Memória registrada de ${chapterId}`,
    facts: [
      { id: `F-${chapterId}`, statement: `Fato de ${chapterId}`, status: 'active', quote: `Segundo parágrafo de ${chapterId}` },
      ...(fatoNovo ? [{ ...fatoNovo, status: 'active', kind: 'personagem', foraDoCanon: true }] : []),
    ],
    openThreads: [],
  }
}

async function criarLivroEnsaio(opcoes: {
  totalCapitulos: number
  atos: Array<{ id: string; titulo: string; ultimoCapitulo: string }>
  maxPorCap?: Record<string, number>
}) {
  seqLivro++
  const id = `livro-f5-${seqLivro}`
  const pasta = join(livros, id)
  const escrever = async (rel: string, texto: string) => {
    await mkdir(dirname(join(pasta, rel)), { recursive: true })
    await writeFile(join(pasta, rel), texto)
  }

  const chapters = Array.from({ length: opcoes.totalCapitulos }, (_, idx) => {
    const num = idx + 1
    const capId = `P0${num}`
    return {
      id: capId,
      order: num,
      title: `Capítulo ${num}`,
      pov: 'Remi',
      wordRange: { min: 25, max: opcoes.maxPorCap?.[capId] ?? 300 },
      sceneIds: [`${capId}A`, `${capId}B`],
      plan: [
        { path: 'planejamento/CONCEPCAO.md' },
        { path: 'planejamento/MAPA.md', section: `### ${capId}` },
      ],
      voiceRefs: [{ path: 'VOZ.md' }],
      outputPath: `manuscrito/capitulo-0${num}.md`,
    }
  })

  await escrever(
    'livro.json',
    JSON.stringify({
      language: 'pt-BR',
      // Estes testes cobrem a esteira, não a calibração por narrador (tests/inngest/fase1-autonomo.test.ts).
      calibracaoPorNarrador: false,
      chapters,
      atos: opcoes.atos,
    }),
  )
  await escrever('VOZ.md', '# Voz\n\nFrases claras e objetivas.\n')
  await escrever('CANON.md', '# Canon\n\nCasaco oficial verde-oliva no cais norte.\n')
  await escrever('planejamento/CONCEPCAO.md', '# Concepção\n\nHistória do porto.\n')
  const secoes = chapters.map((c) => `### ${c.id}\n\nCenas ${c.sceneIds.join(' e ')}.`).join('\n\n')
  await escrever('planejamento/MAPA.md', `# Mapa\n\n${secoes}\n`)

  const git = (...args: string[]) =>
    execFileSync('git', ['-c', 'user.name=teste', '-c', 'user.email=teste@localhost', ...args], { cwd: pasta, stdio: 'pipe' }).toString().trim()
  git('init', '-q', '-b', 'main')
  git('add', '-A')
  git('commit', '-q', '-m', 'base')
  return { id, pasta, git }
}

beforeAll(async () => {
  await exigirAmbienteDeTesteLimpo()
  raiz = await pastaTemp('inngest-livro-f5')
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

describe('Fase 5 (livro inteiro): fechamento, compilação e relatório final', () => {
  it('Cenário 1: único POST /plot/livros fecha 4 capítulos e 2 atos até LIVRO-COMPLETO.md e RELATORIO-FINAL.md com contagem exata de chamadas', async () => {
    // P02 tem max 60 (texto de ~71 palavras fica na tolerância +40% até 84 -> gera aviso de extensão).
    const livro = await criarLivroEnsaio({
      totalCapitulos: 4,
      atos: [
        { id: 'ato1', titulo: 'Primeiro Ato', ultimoCapitulo: 'P02' },
        { id: 'ato2', titulo: 'Segundo Ato', ultimoCapitulo: 'P04' },
      ],
      maxPorCap: { P02: 60 },
    })

    const fatoNovoP01 = {
      id: 'F-P01-NOVO',
      statement: 'Lior carrega uma mochila fechada no turno da noite.',
      quote: 'Lior esperava junto ao portão lateral com a mochila fechada',
    }
    const fatoNovoP03 = {
      id: 'F-P03-NOVO',
      statement: 'O vento frio sopra do norte antes da maré baixar.',
      quote: 'antes que o vento frio mudasse o rumo do barco ancorado na maré baixa',
    }

    const parecerAto1 = [
      '## Veredito',
      'Um erro objetivo em P01 e duas notas de risco/gosto em P02.',
      '',
      '## Macro',
      'Abertura firme.',
      '',
      secaoDimensoes('observava a lanterna no galpão de madeira'),
      '## Micro',
      '- **Capítulo:** P01',
      '- **Trecho:** "com o casaco azul dobrado no braço"',
      '- **Problema:** no cânone o casaco é verde-oliva',
      '- **Gravidade:** erro',
      '- **Sugestão:** trocar azul por verde-oliva',
      '',
      '- **Capítulo:** P02',
      '- **Trecho:** "observava a lanterna no galpão de madeira"',
      '- **Problema:** imagem repetida de P01',
      '- **Gravidade:** risco',
      '- **Sugestão:** variar o ponto de luz',
      '',
      '- **Capítulo:** P02',
      '- **Trecho:** "o barco ancorado na maré baixa"',
      '- **Problema:** preferência de ritmo na descrição',
      '- **Gravidade:** gosto',
      '- **Sugestão:** condensar a oração final',
    ].join('\n')

    const parecerAto2 = [
      '## Veredito',
      'Segundo ato limpo com uma nota de gosto.',
      '',
      '## Macro',
      'Progressão clara.',
      '',
      secaoDimensoes('Lior esperava junto ao portão lateral com a mochila fechada'),
      '## Micro',
      '- **Capítulo:** P04',
      '- **Trecho:** "o vento frio mudasse o rumo do barco"',
      '- **Problema:** adjetivação previsível',
      '- **Gravidade:** gosto',
      '- **Sugestão:** cortar "frio"',
    ].join('\n')

    const parecerLivro = [
      '## Veredito',
      'Livro inteiro aprovado sem erros.',
      '',
      '## Macro',
      'Arco fechado.',
      '',
      secaoDimensoes('com o casaco verde-oliva dobrado no braço'),
      '## Micro',
      'Nenhum achado.',
    ].join('\n')

    await reiniciarFakes(fakes, {
      'claude:escritor': [
        { texto: textoCapitulo('P01') },
        { texto: textoCapitulo('P02') },
        { texto: textoCapitulo('P03') },
        { texto: textoCapitulo('P04') },
      ],
      'claude:auditor factual': [
        // 1. P01: pass com 1 achado optional preservado no texto final.
        {
          json: auditorPass('P01', [
            {
              id: 'F-O1',
              severity: 'optional',
              basis: 'initial',
              evidence: { kind: 'candidate', quote: 'o barco ancorado na maré baixa' },
              issue: 'Poderia enxugar o fim do parágrafo.',
              instruction: 'Cortar a expressão final se desejar.',
            },
          ]),
        },
        // 2. P02: pass limpo.
        { json: auditorPass('P02') },
        // 3. P03 r0: revise com F-01.
        {
          json: {
            ...auditorPass('P03'),
            verdict: 'revise',
            findings: [
              {
                id: 'F-01',
                severity: 'required',
                basis: 'initial',
                evidence: { kind: 'candidate', quote: 'conferia a prancheta da doca nove' },
                issue: 'doca errada',
                instruction: 'doca dez',
              },
            ],
          },
        },
        // 4. P03 r1: pass.
        {
          json: {
            ...auditorPass('P03'),
            resolutions: [{ findingId: 'F-01', status: 'resolved' }],
            changedSpanChecks: [{ spanId: 'T001', status: 'finding', findingId: 'F-01' }],
          },
        },
        // 5. P04: pass limpo.
        { json: auditorPass('P04') },
      ],
      'claude:auditor de voz': [
        { json: auditorVozPass('P01') },
        { json: auditorVozPass('P02') },
        { json: auditorVozPass('P03') },
        { json: auditorVozPass('P03', [], { changedSpanChecks: [{ spanId: 'T001', status: 'ok' }] }) },
        { json: auditorVozPass('P04') },
      ],
      'claude:auditor': [
        // Reauditoria de P01 após correção do ato 1 (preserva F-P01 e F-P01-NOVO registrados):
        {
          json: {
            ...auditorPass('P01'),
            continuity: registradorDelta('P01', fatoNovoP01),
            resolutions: [{ findingId: 'ATO-ato1-v1-01', status: 'resolved' }],
            changedSpanChecks: [{ spanId: 'T001', status: 'finding', findingId: 'ATO-ato1-v1-01' }],
          },
        },
      ],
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
        {
          json: {
            edicoes: [
              {
                findingId: 'F-01',
                antes: 'conferia a prancheta da doca nove',
                depois: 'conferia a prancheta da doca dez',
              },
            ],
            blockers: [],
          },
        },
      ],
      'claude:registrador': [
        // 1. Aceite de P01.
        { json: registradorDelta('P01', fatoNovoP01) },
        // 2. Aceite de P02.
        { json: registradorDelta('P02') },
        // 3. Regravação de P01 após aplicação do ato 1.
        { json: registradorDelta('P01', fatoNovoP01) },
        // 4. Aceite de P03.
        { json: registradorDelta('P03', fatoNovoP03) },
        // 5. Aceite de P04.
        { json: registradorDelta('P04') },
      ],
      'claude:revisor de ato': [
        { texto: parecerAto1 },
        { texto: parecerAto2 },
        { texto: parecerLivro },
      ],
    })

    const inicio = await post('/plot/livros', { livro: livro.id })
    expect(inicio.status).toBe(202)

    const final = await esperarLivroEstado(livro.id, (s) => s.estado === 'concluido')
    expect(final.resultado).toMatchObject({
      resultado: 'concluido',
      livro: livro.id,
      capitulosAceitos: ['P01', 'P02', 'P03', 'P04'],
      atosRevisados: ['ato1', 'ato2'],
      fechamento: {
        arquivoLivroCompleto: 'manuscrito/LIVRO-COMPLETO.md',
        arquivoRelatorioFinal: 'RELATORIO-FINAL.md',
        totalCapitulos: 4,
      },
    })
    expect(final.resultado.fechamento.totalPalavras).toBeGreaterThan(200)
    expect(final.resultado.fechamento.commit).toBe(livro.git('rev-parse', 'HEAD'))
    expect(livro.git('log', '--oneline', '-1')).toContain(`Fecha o livro ${livro.id}`)

    const livroCompleto = await readFile(join(livro.pasta, 'manuscrito/LIVRO-COMPLETO.md'), 'utf-8')
    const i1 = livroCompleto.indexOf('## Capítulo 1')
    const i2 = livroCompleto.indexOf('## Capítulo 2')
    const i3 = livroCompleto.indexOf('## Capítulo 3')
    const i4 = livroCompleto.indexOf('## Capítulo 4')
    expect(i1).toBeGreaterThan(0)
    expect(i2).toBeGreaterThan(i1)
    expect(i3).toBeGreaterThan(i2)
    expect(i4).toBeGreaterThan(i3)
    expect(livroCompleto).toContain('casaco verde-oliva dobrado no braço')
    expect(livroCompleto).toContain('prancheta da doca dez')

    const relatorio = await readFile(join(livro.pasta, 'RELATORIO-FINAL.md'), 'utf-8')
    expect(relatorio).toContain('## Riscos e gostos das revisões de ato e do livro')
    expect(relatorio).toContain('[risco] P02 (ato ato1)')
    expect(relatorio).toContain('[gosto] P02 (ato ato1)')
    expect(relatorio).toContain('[gosto] P04 (ato ato2)')
    expect(relatorio).toContain('## Opcionais em aberto')
    expect(relatorio).toContain('Poderia enxugar o fim do parágrafo.')
    expect(relatorio).toContain('## Fatos novos fora do CANON')
    expect(relatorio).toContain(fatoNovoP01.statement)
    expect(relatorio).toContain(fatoNovoP03.statement)
    expect(relatorio).toContain('## Avisos de extensão')
    expect(relatorio).toContain('Capítulo P02:')
    expect(relatorio).toContain('acima do máximo nominal')
    expect(relatorio).toContain('## Dimensões subdesenvolvidas')
    expect(relatorio).toContain('Nenhuma dimensão subdesenvolvida')

    const chamadas = await lerChamadas(fakes)
    expect(contar(chamadas, 'escritor')).toBe(4)
    expect(contar(chamadas, 'auditor factual')).toBe(5)
    expect(contar(chamadas, 'auditor de voz')).toBe(5)
    expect(contar(chamadas, 'auditor')).toBe(1)
    // P01 (erro), P02 (risco, bloqueado pelo revisor) e P03 (revisão do capítulo).
    expect(contar(chamadas, 'revisor')).toBe(3)
    expect(contar(chamadas, 'registrador')).toBe(5)
    expect(contar(chamadas, 'revisor de ato')).toBe(3)
    expect(contar(chamadas, 'intimidade')).toBe(0)
    expect(chamadas).toHaveLength(26)
  }, 90_000)
})
