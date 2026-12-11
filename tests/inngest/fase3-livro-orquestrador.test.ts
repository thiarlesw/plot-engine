// Fase 3 (livro inteiro): testes de integração do orquestrador `workflow livro` no Inngest.
// Cobre: livro de 4 caps/2 atos até concluído, bloqueio no pré-voo sem chamadas pagas,
// isolamento multi-livro + retomada automática após POST /plot/decidir, agy 401/403 não-bloqueante na escrita
// mas bloqueante no fechamento (+ limpeza/retomada), e /pausar + guarda 409 + /retomar + propagação de cancelamento.
// Nenhuma chamada real a claude/agy: somente CLIs falsas e pastas temporárias em /tmp.
import { fileURLToPath } from 'node:url'
import { execFileSync, spawn, type ChildProcess } from 'node:child_process'
import { access, mkdir, open, readFile, rm, writeFile } from 'node:fs/promises'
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
    // Espera curta de cota (429) para o Cenário 6; o padrão de produção é de minutos.
    PLOT_COTA_ESPERA_INICIAL_MS: '3000',
    // Estes cenários provam a falha da esteira e a retomada pela rota; a retomada automática tem teste próprio
    // (tests/livro-retomada-automatica.test.ts) e, ligada, esperaria minutos antes de falhar.
    PLOT_RETOMADAS_AUTOMATICAS: '0',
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
  timeoutMs = 60_000,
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

async function esperarRunEstado(runId: string, estados: string[], timeoutMs = 30_000): Promise<Record<string, any>> {
  const inicio = Date.now()
  let ultimo: Record<string, any> | undefined
  while (Date.now() - inicio < timeoutMs) {
    const r = await get(`/plot/runs/${runId}`)
    if (r.status === 200) {
      ultimo = r.corpo
      if (estados.includes(String(r.corpo.estado))) return r.corpo
    }
    await dormir(150)
  }
  throw new Error(`run ${runId} não atingiu ${estados.join('|')}; último: ${JSON.stringify(ultimo)}`)
}

function textoCapitulo(id: string): string {
  const palavrasBase =
    `${id} Remi caminhou pelo cais norte com o casaco azul dobrado no braço enquanto observava a lanterna no galpão de madeira ` +
    `e conferia a prancheta da doca nove antes que o vento frio mudasse o rumo do barco ancorado na maré baixa ` +
    `Lior esperava junto ao portão lateral com a mochila fechada e o relógio marcando o início exato do turno da noite`
  return `${palavrasBase}.\n\nSegundo parágrafo de ${id} com continuidade direta dos fatos no pátio vazio do porto.`
}

function auditorPass(chapterId: string) {
  return {
    chapterId,
    verdict: 'pass',
    findings: [],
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

async function criarLivroEnsaio(opcoes: { totalCapitulos: number; atos: Array<{ id: string; titulo: string; ultimoCapitulo: string }>; quebrarPlano?: boolean }) {
  seqLivro++
  const id = `livro-f3-${seqLivro}`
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
      wordRange: { min: 25, max: 300 },
      sceneIds: [`${capId}A`, `${capId}B`],
      plan: [
        { path: 'planejamento/CONCEPCAO.md' },
        { path: 'planejamento/MAPA.md', section: `### ${capId}` },
      ],
      voiceRefs: [{ path: 'VOZ.md' }],
      // Formato do livro real (achado 9 da auditoria contra o Bun): o id do capítulo não é o nome do arquivo.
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
  if (!opcoes.quebrarPlano) {
    await escrever('planejamento/CONCEPCAO.md', '# Concepção\n\nHistória do porto.\n')
    const secoes = chapters.map((c) => `### ${c.id}\n\nCenas ${c.sceneIds.join(' e ')}.`).join('\n\n')
    await escrever('planejamento/MAPA.md', `# Mapa\n\n${secoes}\n`)
  } else {
    await escrever('planejamento/CONCEPCAO.md', '# Concepção\n\nIncompleto de propósito.\n')
  }

  const git = (...args: string[]) =>
    execFileSync('git', ['-c', 'user.name=teste', '-c', 'user.email=teste@localhost', ...args], { cwd: pasta, stdio: 'pipe' }).toString()
  git('init', '-q', '-b', 'main')
  git('add', '-A')
  git('commit', '-q', '-m', 'base')
  return { id, pasta, git }
}

const parecerAtoLimpo = [
  '## Veredito',
  'Ato revisado sem erros objetivos.',
  '',
  '## Macro',
  'Ritmo consistente.',
  '',
  secaoDimensoes('com o casaco azul dobrado no braço'),
  '## Micro',
  'Nenhum achado.',
].join('\n')

beforeAll(async () => {
  await exigirAmbienteDeTesteLimpo()
  raiz = await pastaTemp('inngest-livro-f3')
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

describe('Fase 3 (livro inteiro): orquestrador workflow livro', () => {
  it('Cenário 1: escreve 4 capítulos e 2 atos do zero até concluído, corrigindo erro do ato 1 e passando no portão final', async () => {
    const livro = await criarLivroEnsaio({
      totalCapitulos: 4,
      atos: [
        { id: 'ato1', titulo: 'Primeiro Ato', ultimoCapitulo: 'P02' },
        { id: 'ato2', titulo: 'Segundo Ato', ultimoCapitulo: 'P04' },
      ],
    })

    const parecerAto1ComErro = [
      '## Veredito',
      'Um erro objetivo em P01 e duas notas de risco/gosto.',
      '',
      '## Macro',
      'Bom começo.',
      '',
      secaoDimensoes('com o casaco azul dobrado no braço'),
      '## Micro',
      '### P01',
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
      '- **Sugestão:** variar objeto',
      '',
      '- **Capítulo:** P02',
      '- **Trecho:** "o barco ancorado na maré baixa"',
      '- **Problema:** preferência por maré alta',
      '- **Gravidade:** gosto',
      '- **Sugestão:** trocar para maré alta',
    ].join('\n')

    await reiniciarFakes(fakes, {
      'claude:escritor': [
        { texto: textoCapitulo('P01') },
        { texto: textoCapitulo('P02') },
        { texto: textoCapitulo('P03') },
        { texto: textoCapitulo('P04') },
      ],
      'claude:auditor factual': [
        { json: auditorPass('P01') },
        { json: auditorPass('P02') },
        // P03 não passa de primeira (achado 9): revise, revisão e reauditoria que preserva a continuidade.
        {
          json: {
            ...auditorPass('P03'),
            verdict: 'revise',
            findings: [{ id: 'F-01', severity: 'required', basis: 'initial', evidence: { kind: 'candidate', quote: 'conferia a prancheta da doca nove' }, issue: 'doca errada', instruction: 'doca dez' }],
          },
        },
        {
          json: {
            ...auditorPass('P03'),
            resolutions: [{ findingId: 'F-01', status: 'resolved' }],
            changedSpanChecks: [{ spanId: 'T001', status: 'finding', findingId: 'F-01' }],
          },
        },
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
        // Reauditoria de P01 após correção do ato 1 (aplicar-revisao-ato.ts):
        {
          json: {
            ...auditorPass('P01'),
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
        { json: { edicoes: [{ findingId: 'F-01', antes: 'conferia a prancheta da doca nove', depois: 'conferia a prancheta da doca dez' }], blockers: [] } },
      ],
      'claude:revisor de ato': [
        { texto: parecerAto1ComErro },
        { texto: parecerAtoLimpo },
        { texto: parecerAtoLimpo },
      ],
    })

    const inicio = await post('/plot/livros', { livro: livro.id })
    expect(inicio.status).toBe(202)
    expect(inicio.corpo.aceita).toBe(true)

    const final = await esperarLivroEstado(livro.id, (s) => s.estado === 'concluido')
    expect(final.resultado).toMatchObject({
      resultado: 'concluido',
      livro: livro.id,
      capitulosAceitos: ['P01', 'P02', 'P03', 'P04'],
      atosRevisados: ['ato1', 'ato2'],
    })
    expect(final.resultado.riscosEGostos).toHaveLength(2)

    const p01 = await readFile(join(livro.pasta, 'manuscrito/capitulo-01.md'), 'utf-8')
    expect(p01).toContain('casaco verde-oliva dobrado no braço')
    for (const n of [1, 2, 3, 4]) {
      await access(join(livro.pasta, 'manuscrito', `capitulo-0${n}.md`))
    }
    for (const par of ['ato1.md', 'ato2.md', 'livro.md']) {
      await access(join(livro.pasta, 'pareceres', 'atos', par))
    }

    expect(await readFile(join(livro.pasta, 'manuscrito/capitulo-03.md'), 'utf-8')).toContain('prancheta da doca dez')
    const continuidade = JSON.parse(await readFile(join(livro.pasta, 'continuidade.json'), 'utf-8'))
    expect(continuidade.capitulos.find((c: { chapterId: string }) => c.chapterId === 'P03').continuity.facts.map((f: { id: string }) => f.id)).toEqual(['F-P03'])

    const chamadas = await lerChamadas(fakes)
    expect(contar(chamadas, 'escritor')).toBe(4)
    // P01 (erro), P02 (risco, bloqueado pelo revisor) e P03 (revisão do capítulo).
    expect(contar(chamadas, 'revisor')).toBe(3)
    expect(contar(chamadas, 'auditor factual')).toBe(5)
    expect(contar(chamadas, 'auditor de voz')).toBe(5)
    expect(contar(chamadas, 'auditor')).toBe(1)
    expect(contar(chamadas, 'revisor de ato')).toBe(3)
  }, 60_000)

  it('Cenário 2: conferência integral antes da primeira chamada bloqueia livro inconsistente com zero chamadas pagas', async () => {
    const livro = await criarLivroEnsaio({
      totalCapitulos: 2,
      atos: [{ id: 'ato1', titulo: 'Ato 1', ultimoCapitulo: 'P02' }],
      quebrarPlano: true,
    })

    const inicio = await post('/plot/livros', { livro: livro.id })
    expect(inicio.status).toBe(202)

    const final = await esperarLivroEstado(livro.id, (s) => s.estado === 'concluido')
    expect(final.resultado.resultado).toBe('bloqueado')
    expect(final.resultado.bloqueios.length).toBeGreaterThan(0)
    const chamadas = await lerChamadas(fakes)
    expect(chamadas).toHaveLength(0)
  }, 30_000)

  // Achado 9 da auditoria contra o Bun (06/12/2026): o livro real não declara `atos`; só existe o portão do livro inteiro.
  it('Cenário 2b: livro sem atos escreve os capítulos e fecha só com a revisão do livro inteiro', async () => {
    const livro = await criarLivroEnsaio({ totalCapitulos: 2, atos: [] })
    await reiniciarFakes(fakes, {
      'claude:escritor': [{ texto: textoCapitulo('P01') }, { texto: textoCapitulo('P02') }],
      'claude:auditor factual': [{ json: auditorPass('P01') }, { json: auditorPass('P02') }],
      'claude:auditor de voz': [{ json: auditorVozPass('P01') }, { json: auditorVozPass('P02') }],
      'claude:revisor de ato': [{ texto: parecerAtoLimpo }],
    })
    const inicio = await post('/plot/livros', { livro: livro.id })
    expect(inicio.status).toBe(202)
    const final = await esperarLivroEstado(livro.id, (s) => s.estado === 'concluido')
    expect(final.resultado).toMatchObject({ resultado: 'concluido', capitulosAceitos: ['P01', 'P02'] })
    await access(join(livro.pasta, 'manuscrito/capitulo-01.md'))
    await access(join(livro.pasta, 'manuscrito/capitulo-02.md'))
    await access(join(livro.pasta, 'pareceres/atos/livro.md'))
    await access(join(livro.pasta, 'pareceres/atos/livro-revisado.json'))
    const chamadas = await lerChamadas(fakes)
    expect(contar(chamadas, 'revisor de ato')).toBe(1)
  }, 60_000)

  it('Cenário 3: livro A que falha em capítulo blocked não trava livro B, e /retomar recupera livro A até concluir', async () => {
    const livroA = await criarLivroEnsaio({
      totalCapitulos: 2,
      atos: [{ id: 'ato1', titulo: 'Ato 1', ultimoCapitulo: 'P02' }],
    })
    const livroB = await criarLivroEnsaio({
      totalCapitulos: 2,
      atos: [{ id: 'ato1', titulo: 'Ato 1', ultimoCapitulo: 'P02' }],
    })

    await reiniciarFakes(fakes, {
      'claude:escritor': [{ texto: textoCapitulo('P01') }],
      'claude:auditor factual': [
        {
          json: {
            ...auditorPass('P01'),
            verdict: 'blocked',
            findings: [
              {
                id: 'F-BLK-1',
                severity: 'required',
                basis: 'initial',
                category: 'canon',
                // blocked exige authority_conflict ou scope (regra do Bun portada em livro/validacao.ts, politica.js:3516).
                evidence: { kind: 'authority_conflict', sources: ['CANON.md', 'planejamento/MAPA.md'] },
                issue: 'Ponto pendente no livro A',
                instruction: 'Corrigir conflito no roteiro',
              },
            ],
          },
        },
      ],
      'claude:auditor de voz': [{ json: auditorVozPass('P01') }],
    })

    const resA = await post('/plot/livros', { livro: livroA.id })
    expect(resA.status).toBe(202)

    const falhaA = await esperarLivroEstado(livroA.id, (s) => s.estado === 'falhou')
    expect(String(falhaA.erro ?? '')).toContain('terminou em "falhou"')

    // Prepara roteiro completo para o livro B concluir sozinho após falha do livro A.
    await reiniciarFakes(fakes, {
      'claude:escritor': [{ texto: textoCapitulo('P01') }, { texto: textoCapitulo('P02') }],
      'claude:auditor factual': [{ json: auditorPass('P01') }, { json: auditorPass('P02') }],
      'claude:auditor de voz': [{ json: auditorVozPass('P01') }, { json: auditorVozPass('P02') }],
      'claude:revisor de ato': [{ texto: parecerAtoLimpo }, { texto: parecerAtoLimpo }],
    })

    const resB = await post('/plot/livros', { livro: livroB.id })
    expect(resB.status).toBe(202)
    const finalB = await esperarLivroEstado(livroB.id, (s) => s.estado === 'concluido')
    expect(finalB.resultado.capitulosAceitos).toEqual(['P01', 'P02'])

    // Agora retoma o livro A com o roteiro corrigido -> esteira do livro A avança sozinha até P02, ato1 e livro.
    await reiniciarFakes(fakes, {
      'claude:escritor': [{ texto: textoCapitulo('P01') }, { texto: textoCapitulo('P02') }],
      'claude:auditor factual': [{ json: auditorPass('P01') }, { json: auditorPass('P02') }],
      'claude:auditor de voz': [{ json: auditorVozPass('P01') }, { json: auditorVozPass('P02') }],
      'claude:revisor de ato': [{ texto: parecerAtoLimpo }, { texto: parecerAtoLimpo }],
    })
    const ret = await post(`/plot/livros/${livroA.id}/retomar`, {})
    expect(ret.status).toBe(202)

    const finalA = await esperarLivroEstado(livroA.id, (s) => s.estado === 'concluido')
    expect(finalA.resultado.capitulosAceitos).toEqual(['P01', 'P02'])
    expect(finalA.resultado.atosRevisados).toEqual(['ato1'])
  }, 60_000)

  it('Cenário 5: /pausar para no ponto seguro com 409 em avulso, /retomar termina, e cancelar propaga para a sub-run', async () => {
    const livro = await criarLivroEnsaio({
      totalCapitulos: 2,
      atos: [{ id: 'ato1', titulo: 'Ato 1', ultimoCapitulo: 'P02' }],
    })

    await reiniciarFakes(fakes, {
      'claude:escritor': [{ texto: textoCapitulo('P01'), esperaMs: 1200 }, { texto: textoCapitulo('P02') }],
      'claude:auditor factual': [{ json: auditorPass('P01') }, { json: auditorPass('P02') }],
      'claude:auditor de voz': [{ json: auditorVozPass('P01') }, { json: auditorVozPass('P02') }],
      'claude:revisor de ato': [{ texto: parecerAtoLimpo }, { texto: parecerAtoLimpo }],
    })

    const inicio = await post('/plot/livros', { livro: livro.id })
    expect(inicio.status).toBe(202)

    await esperarLivroEstado(livro.id, (s) => s.estado === 'em_execucao' && s.subrunAtiva?.capitulo === 'P01')
    const pause = await post(`/plot/livros/${livro.id}/pausar`, {})
    expect(pause.status).toBe(200)
    expect(pause.corpo.pausaSolicitada).toBe(true)

    const pausado = await esperarLivroEstado(livro.id, (s) => s.estado === 'pausado')
    expect(pausado.progresso.capitulosAceitos).toEqual(['P01'])
    expect(pausado.progresso.capitulosRestantes).toEqual(['P02'])
    await access(join(livro.pasta, 'manuscrito/capitulo-01.md'))

    const avulso = await post('/plot/capitulos', { livro: livro.id, capitulo: 'P02' })
    expect(avulso.status).toBe(409)
    const duplicado = await post('/plot/livros', { livro: livro.id })
    expect(duplicado.status).toBe(409)

    const retomar = await post(`/plot/livros/${livro.id}/retomar`, {})
    expect(retomar.status).toBe(202)
    const concluido = await esperarLivroEstado(livro.id, (s) => s.estado === 'concluido')
    expect(concluido.resultado.capitulosAceitos).toEqual(['P01', 'P02'])

    // Parte B: cancelar a run de livro propaga o cancelamento para a sub-run ativa.
    const livroCancel = await criarLivroEnsaio({
      totalCapitulos: 2,
      atos: [{ id: 'ato1', titulo: 'Ato 1', ultimoCapitulo: 'P02' }],
    })
    await reiniciarFakes(fakes, {
      'claude:escritor': [{ texto: textoCapitulo('P01'), esperaMs: 1500 }],
      'claude:auditor factual': [{ json: auditorPass('P01') }],
      'claude:auditor de voz': [{ json: auditorVozPass('P01') }],
    })

    const iniCancel = await post('/plot/livros', { livro: livroCancel.id })
    expect(iniCancel.status).toBe(202)
    const comSub = await esperarLivroEstado(
      livroCancel.id,
      (s) => s.estado === 'em_execucao' && typeof s.subrunAtiva?.id === 'string',
    )
    const subId = comSub.subrunAtiva.id as string

    const cancel = await post(`/plot/runs/${iniCancel.corpo.runId}/cancelar`, {})
    expect(cancel.status).toBe(200)
    expect(cancel.corpo.estado).toBe('cancelado')

    const livroCancelado = await esperarRunEstado(iniCancel.corpo.runId, ['cancelado'])
    expect(livroCancelado.estado).toBe('cancelado')
    const subCancelada = await esperarRunEstado(subId, ['cancelado'])
    expect(subCancelada.estado).toBe('cancelado')
  }, 60_000)

  it('Cenário 6: cota esgotada (429) no claude (escritor e revisor de ato) espera dentro da run, mostra "aguardando cota até" no livro e segue sozinha até concluir', async () => {
    const livro = await criarLivroEnsaio({ totalCapitulos: 1, atos: [] })
    await reiniciarFakes(fakes, {
      'claude:escritor': [{ tipo: 'cota' }, { texto: textoCapitulo('P01') }],
      'claude:auditor factual': [{ json: auditorPass('P01') }],
      'claude:auditor de voz': [{ json: auditorVozPass('P01') }],
      'claude:revisor de ato': [{ tipo: 'cota' }, { texto: parecerAtoLimpo }],
    })
    const inicio = await post('/plot/livros', { livro: livro.id })
    expect(inicio.status).toBe(202)

    // Durante a espera do claude: o estado do livro diz que aguarda cota, de qual CLI e até quando.
    const esperandoClaude = await esperarLivroEstado(livro.id, (s) => s.aguardandoCota?.cli === 'claude')
    expect(esperandoClaude.estado).toBe('em_execucao')
    expect(esperandoClaude.aguardandoCota).toMatchObject({ cli: 'claude', tentativa: 1 })
    expect(Number.isNaN(Date.parse(esperandoClaude.aguardandoCota.ate))).toBe(false)
    expect(Date.parse(esperandoClaude.aguardandoCota.ate)).toBeGreaterThan(Date.now() - 5_000)

    // A revisão do livro inteiro (agora também claude, Opus) espera a cota em vez de falhar: o contador de revisor de ato abaixo prova.

    const final = await esperarLivroEstado(livro.id, (s) => s.estado === 'concluido')
    expect(final.resultado).toMatchObject({ resultado: 'concluido', capitulosAceitos: ['P01'] })
    expect(final.aguardandoCota).toBeUndefined()
    const chamadas = await lerChamadas(fakes)
    expect(contar(chamadas, 'escritor')).toBe(2)
    expect(contar(chamadas, 'revisor de ato')).toBe(2)
  }, 90_000)
})
