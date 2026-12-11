// Portão de ato e pré-voo: achado 6 da auditoria contra o Bun (06/12/2026). Sem servidor Inngest: os handlers rodam com
// um `step` falso que executa cada step na hora, e o agy é a CLI falsa.
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { criarFuncaoLivro } from '../src/inngest/livro'
import { criarFuncaoRevisaoDeAto } from '../src/inngest/revisao-de-ato'
import { obterRunLocal, reservarRun } from '../src/inngest/runs'
import { conferirLivro, conferirPlano } from '../src/livro/conferencia'
import { secaoDimensoes } from './helpers/dimensoes'
import { instalarClisFalsas } from './helpers/fake'
import { criarLivro, LIVRO } from './helpers/livro'
import { pastaTemp } from './helpers/tmp'

type Evento = { name: string; data: Record<string, unknown> }
const pathOriginal = process.env.PATH

function handler(criar: (i: { createFunction: (...a: any[]) => any }) => unknown) {
  let fn: ((ctx: unknown) => Promise<unknown>) | undefined
  criar({ createFunction: (_c: unknown, f: (ctx: unknown) => Promise<unknown>) => ((fn = f), {}) })
  return fn!
}

async function rodar(criar: (i: { createFunction: (...a: any[]) => any }) => unknown, data: Record<string, unknown>) {
  const enviados: Evento[] = []
  const step = {
    run: async <T>(_id: string, fn: () => Promise<T> | T) => fn(),
    sendEvent: async (_id: string, evento: Evento) => (enviados.push(evento), { ids: [`evento-${enviados.length}`] }),
  }
  const retorno = await handler(criar)({ event: { data }, step, runId: `run-${String(data.sessaoId)}` })
  return { retorno, enviados }
}

async function preparar(opcoes: { atos?: unknown[] } = {}) {
  const raiz = await pastaTemp('portao-ato')
  process.env.PLOT_LIVROS_DIR = join(raiz, 'livros')
  process.env.PLOT_DADOS_DIR = join(raiz, 'dados')
  const livro = await criarLivro(process.env.PLOT_LIVROS_DIR, opcoes)
  return { raiz, ...livro }
}

afterEach(() => {
  delete process.env.PLOT_LIVROS_DIR
  delete process.env.PLOT_DADOS_DIR
  process.env.PATH = pathOriginal
})

describe('pré-voo do dossiê: planejamento do livro e plano do próximo capítulo', () => {
  it('conferirPlano e conferirLivro bloqueiam planejamento ausente e seção do próximo capítulo que não existe', async () => {
    const { pasta } = await preparar()
    const json = JSON.parse(await readFile(join(pasta, 'livro.json'), 'utf-8'))
    json.planning = [{ path: 'planejamento/REGRAS.md' }]
    json.chapters[1].plan.push({ path: 'planejamento/MAPA.md', section: '### Capítulo 02 (P02) inexistente' })
    await writeFile(join(pasta, 'livro.json'), JSON.stringify(json))
    const p01 = (await conferirPlano(LIVRO, 'P01')).bloqueios.join('\n')
    expect(p01).toMatch(/planejamento do livro.*REGRAS\.md|REGRAS\.md.*planejamento do livro/)
    expect(p01).toMatch(/inexistente.*plano do próximo capítulo, P02/)
    expect((await conferirLivro(LIVRO)).bloqueios.join('\n')).toMatch(/REGRAS\.md/)
  })
})

describe('esteira do livro: ato revisado é o que terminou, não o que tem parecer', () => {
  it('ato com parecer gravado mas sem a marca de revisão concluída volta para a fila', async () => {
    const { pasta } = await preparar({ atos: [{ id: 'ato1', ultimoCapitulo: 'P01' }] })
    // O parecer foi gravado e a aplicação parou no autor (sem a marca pareceres/atos/ato1-revisado.json).
    const { mkdir } = await import('node:fs/promises')
    await mkdir(join(pasta, 'pareceres', 'atos'), { recursive: true })
    await writeFile(join(pasta, 'pareceres', 'atos', 'ato1.md'), '## Micro\n\n- **Capítulo:** P01\n- **Gravidade:** erro\n')
    const run = await reservarRun({ tipo: 'livro', livro: LIVRO })
    const { enviados } = await rodar(criarFuncaoLivro, { sessaoId: run.sessaoId, livro: LIVRO })
    expect(enviados[0]).toMatchObject({ name: 'plot/revisao-de-ato.executar', data: { ato: 'ato1' } })
  })
})

describe('portão do livro: releitura sem erro não apaga a pendência da volta anterior', () => {
  it('volta 2 sem achado, mas com pendência da volta 1, para no autor em vez de aprovar limpo', async () => {
    const { raiz } = await preparar()
    const fakes = await instalarClisFalsas(join(raiz, 'fakes'), {
      'claude:revisor de ato': [{ texto: ['## Veredito', 'Limpo.', '', '## Macro', 'ok', '', secaoDimensoes('Remi conferiu o guindaste'), '## Micro', '', 'Nenhum achado.'].join('\n') }],
    })
    process.env.PATH = `${fakes.bin}:${pathOriginal}`
    const pendencia = { capitulo: 'P01', id: 'ATO-livro-v1-01', problema: 'casaco azul contra o cânone', trecho: 'Remi conferiu o guindaste', motivo: 'bloqueio do revisor' }
    const run = await reservarRun({
      tipo: 'revisao-de-ato',
      livro: LIVRO,
      payload: {
        livro: LIVRO, ato: 'livro', fase: 'revisar', volta: 2, aplicar: true, tetoVoltas: 2, avisos: [],
        preparo: { livro: LIVRO, ato: 'livro', capitulos: [{ id: 'P01', caminho: 'manuscrito/P01.md', descricao: 'capítulo P01' }], referencias: [], avisos: [] },
        corrigidos: [{ capitulo: 'P02', commit: 'x', arquivo: 'manuscrito/P02.md', errosResolvidos: 1 }],
        pendencias: [pendencia], errosEncontradosTotal: 2, errosAplicadosTotal: 1, riscosEGostos: [],
      },
    })
    const { retorno } = await rodar(criarFuncaoRevisaoDeAto, { sessaoId: run.sessaoId, livro: LIVRO, ato: 'livro', aplicar: true })
    expect(retorno).toMatchObject({ estado: 'esperando_autor', espera: { aprovadoLimpo: false, pendencias: [pendencia] } })
    expect((await obterRunLocal(run.sessaoId))?.estado).toBe('esperando_autor')
  })
})

// Segunda auditoria contra o Bun, achado 2: no Bun "underdeveloped" é "carente de intervenção" e passa pela deliberação
// (`recordEditorialDecisions`). Aqui não há deliberação. Decisão do autor de 10/12/2026 (beta real): em ato comum a dimensão
// subdesenvolvida é julgamento de gosto e rumo, não trava a esteira: o ato conclui e a dimensão vai ao relatório final.
// No portão do livro inteiro (`ato: 'livro'`) ela continua parando no autor.
const parecerSubdesenvolvido = (micro: string[]) =>
  ['## Veredito', 'O ato não sustenta a relação.', '', '## Macro', 'ok', '', secaoDimensoes('Remi conferiu o guindaste', 'underdeveloped'), '## Micro', '', ...micro].join('\n')
const NOMES_DAS_DIMENSOES = ['creative_quality', 'emergent_potential', 'structure', 'character', 'relationship', 'voice', 'texture']

describe('portão de ato: dimensão underdeveloped (segunda auditoria, achado 2a; decisão de 10/12/2026)', () => {
  it('ato comum sem erro e com dimensão underdeveloped conclui, marca revisado e guarda as dimensões no resultado', async () => {
    const { raiz, pasta } = await preparar({ atos: [{ id: 'ato1', ultimoCapitulo: 'P01' }] })
    const fakes = await instalarClisFalsas(join(raiz, 'fakes'), { 'claude:revisor de ato': [{ texto: parecerSubdesenvolvido(['Nenhum achado.']) }] })
    process.env.PATH = `${fakes.bin}:${pathOriginal}`
    const run = await reservarRun({ tipo: 'revisao-de-ato', livro: LIVRO })
    const { retorno } = await rodar(criarFuncaoRevisaoDeAto, { sessaoId: run.sessaoId, livro: LIVRO, ato: 'ato1', aplicar: true })
    expect(retorno).toMatchObject({ resultado: 'concluido', ato: 'ato1', aprovadoLimpo: true, pendencias: [] })
    const resultado = retorno as { dimensoesSubdesenvolvidas?: Array<{ nome: string }> }
    expect(resultado.dimensoesSubdesenvolvidas?.map((d) => d.nome)).toEqual(NOMES_DAS_DIMENSOES)
    expect((await obterRunLocal(run.sessaoId))?.estado).toBe('concluido')
    const { existsSync } = await import('node:fs')
    expect(existsSync(join(pasta, 'pareceres', 'atos', 'ato1-revisado.json'))).toBe(true)
  })

  it('ato comum com o erro aplicado, sem pendência e com dimensão underdeveloped, conclui com as dimensões', async () => {
    const { raiz, pasta } = await preparar({ atos: [{ id: 'ato1', ultimoCapitulo: 'P01' }] })
    // Linha sem violação antiga da base formal: a correção confere a linha que muda inteira (achado 3b).
    const micro = ['### P01', '- **Capítulo:** P01', '- **Trecho:** "Parágrafo 3 do primeiro capítulo"', '- **Problema:** contra o cânone', '- **Gravidade:** erro', '- **Sugestão:** corrija']
    const fakes = await instalarClisFalsas(join(raiz, 'fakes'), {
      'claude:revisor de ato': [{ texto: parecerSubdesenvolvido(micro) }],
      'claude:revisor': [{ json: { edicoes: [{ findingId: 'ATO-ato1-v1-01', antes: 'Parágrafo 3 do primeiro capítulo, com algumas', depois: 'Parágrafo 3 do primeiro capítulo, com poucas' }], blockers: [] } }],
      'claude:auditor': [{ json: auditorDaCorrecao('ATO-ato1-v1-01') }],
    })
    process.env.PATH = `${fakes.bin}:${pathOriginal}`
    const run = await reservarRun({ tipo: 'revisao-de-ato', livro: LIVRO })
    const { retorno } = await rodar(criarFuncaoRevisaoDeAto, { sessaoId: run.sessaoId, livro: LIVRO, ato: 'ato1', aplicar: true })
    expect(await readFile(join(pasta, 'manuscrito', 'P01.md'), 'utf-8')).toContain('Parágrafo 3 do primeiro capítulo, com poucas')
    expect(retorno).toMatchObject({ resultado: 'concluido', aprovadoLimpo: true, errosAplicados: 1, pendencias: [] })
    expect((retorno as { dimensoesSubdesenvolvidas?: unknown[] }).dimensoesSubdesenvolvidas).toHaveLength(7)
    const { existsSync } = await import('node:fs')
    expect(existsSync(join(pasta, 'pareceres', 'atos', 'ato1-revisado.json'))).toBe(true)
  })

  it('o portão do livro inteiro (ato: livro) segue parando no autor com a dimensão underdeveloped', async () => {
    const { raiz, pasta } = await preparar()
    // O portão do livro exige o manuscrito de todos os capítulos.
    await writeFile(join(pasta, 'manuscrito', 'P02.md'), 'Parágrafo do segundo capítulo.\n')
    const fakes = await instalarClisFalsas(join(raiz, 'fakes'), { 'claude:revisor de ato': [{ texto: parecerSubdesenvolvido(['Nenhum achado.']) }] })
    process.env.PATH = `${fakes.bin}:${pathOriginal}`
    const run = await reservarRun({ tipo: 'revisao-de-ato', livro: LIVRO })
    const { retorno } = await rodar(criarFuncaoRevisaoDeAto, { sessaoId: run.sessaoId, livro: LIVRO, ato: 'livro', aplicar: true })
    expect(retorno).toMatchObject({ estado: 'esperando_autor', espera: { aprovadoLimpo: false, errosRestantes: [], pendencias: [] } })
    const espera = (retorno as { espera: { dimensoesSubdesenvolvidas?: Array<{ nome: string }> } }).espera
    expect(espera.dimensoesSubdesenvolvidas?.map((d) => d.nome)).toEqual(NOMES_DAS_DIMENSOES)
    expect((await obterRunLocal(run.sessaoId))?.estado).toBe('esperando_autor')
    const { existsSync } = await import('node:fs')
    expect(existsSync(join(pasta, 'pareceres', 'atos', 'livro-revisado.json'))).toBe(false)
  })
})

// Decisão de 10/12/2026: em ato comum o `risco` também vai ao revisor (repetição entre capítulos é defeito para a VOZ);
// o que ele não aplica não bloqueia e vai ao relatório do autor junto com o `gosto`.
const auditorDaCorrecao = (findingId: string) => ({
  chapterId: 'P01', verdict: 'pass', findings: [], resolutions: [{ findingId, status: 'resolved' }],
  sceneCoverage: [{ id: 'S1A', covered: true }, { id: 'S1B', covered: true }],
  continuity: { summary: 'r', facts: [], openThreads: [] },
  changedSpanChecks: [{ spanId: 'T001', status: 'finding', findingId }],
})
const achadoDeP01 = (gravidade: string, sugestao = 'ajuste') => [
  '- **Capítulo:** P01', '- **Trecho:** "Parágrafo 3 do primeiro capítulo"', '- **Problema:** imagem repetida em outros capítulos', `- **Gravidade:** ${gravidade}`, `- **Sugestão:** ${sugestao}`,
]

describe('portão de ato: risco vai à aplicação em ato comum (decisão de 10/12/2026)', () => {
  it('risco aplicado conclui o ato, conta em riscosAplicados e sai de riscosEGostos; gosto fica', async () => {
    const { raiz, pasta } = await preparar({ atos: [{ id: 'ato1', ultimoCapitulo: 'P01' }] })
    const gosto = ['- **Capítulo:** P01', '- **Trecho:** "Parágrafo 3 do primeiro capítulo"', '- **Problema:** ritmo', '- **Gravidade:** gosto', '- **Sugestão:** condensar']
    const fakes = await instalarClisFalsas(join(raiz, 'fakes'), {
      'claude:revisor de ato': [{ texto: ['## Veredito', 'Um risco de repetição.', '', '## Macro', 'ok', '', secaoDimensoes('Remi conferiu o guindaste'), '## Micro', '', ...achadoDeP01('risco', 'varie a imagem'), '', ...gosto].join('\n') }],
      'claude:revisor': [{ json: { edicoes: [{ findingId: 'ATO-ato1-v1-01', antes: 'Parágrafo 3 do primeiro capítulo, com algumas', depois: 'Parágrafo 3 do primeiro capítulo, com poucas' }], blockers: [] } }],
      'claude:auditor': [{ json: auditorDaCorrecao('ATO-ato1-v1-01') }],
    })
    process.env.PATH = `${fakes.bin}:${pathOriginal}`
    const run = await reservarRun({ tipo: 'revisao-de-ato', livro: LIVRO })
    const { retorno } = await rodar(criarFuncaoRevisaoDeAto, { sessaoId: run.sessaoId, livro: LIVRO, ato: 'ato1', aplicar: true })
    expect(await readFile(join(pasta, 'manuscrito', 'P01.md'), 'utf-8')).toContain('Parágrafo 3 do primeiro capítulo, com poucas')
    expect(retorno).toMatchObject({ resultado: 'concluido', aprovadoLimpo: true, errosAplicados: 0, riscosAplicados: 1, pendencias: [] })
    const { riscosEGostos } = retorno as { riscosEGostos: Array<{ gravidade: string }> }
    expect(riscosEGostos.map((a) => a.gravidade)).toEqual(['gosto'])
    // O pedido ao revisor avisa que o achado é risco e que blocker é resposta válida quando não for edição de prosa.
    const pedido = (await fakes.chamadas()).find((c) => c.papel === 'revisor')!.usuario
    expect(pedido).toContain('Achado de risco, não de erro de fato')
  })

  it('risco que o revisor bloqueia não trava o ato: segue em riscosEGostos e o ato conclui', async () => {
    const { raiz, pasta } = await preparar({ atos: [{ id: 'ato1', ultimoCapitulo: 'P01' }] })
    const fakes = await instalarClisFalsas(join(raiz, 'fakes'), {
      'claude:revisor de ato': [{ texto: ['## Veredito', 'Um risco.', '', '## Macro', 'ok', '', secaoDimensoes('Remi conferiu o guindaste'), '## Micro', '', ...achadoDeP01('risco', 'registrar no plano')].join('\n') }],
      'claude:revisor': [{ json: { edicoes: [], blockers: ['ATO-ato1-v1-01: a sugestão é registrar no plano, não é edição de prosa'] } }],
    })
    process.env.PATH = `${fakes.bin}:${pathOriginal}`
    const run = await reservarRun({ tipo: 'revisao-de-ato', livro: LIVRO })
    const { retorno } = await rodar(criarFuncaoRevisaoDeAto, { sessaoId: run.sessaoId, livro: LIVRO, ato: 'ato1', aplicar: true })
    expect(retorno).toMatchObject({ resultado: 'concluido', aprovadoLimpo: true, errosAplicados: 0, riscosAplicados: 0, pendencias: [] })
    const { riscosEGostos } = retorno as { riscosEGostos: Array<{ gravidade: string }> }
    expect(riscosEGostos.map((a) => a.gravidade)).toEqual(['risco'])
    const { existsSync } = await import('node:fs')
    expect(existsSync(join(pasta, 'pareceres', 'atos', 'ato1-revisado.json'))).toBe(true)
  })

  it('erro que o revisor bloqueia continua bloqueando o ato comum, mesmo com um risco aplicável no mesmo parecer', async () => {
    const { raiz } = await preparar({ atos: [{ id: 'ato1', ultimoCapitulo: 'P01' }] })
    const erro = ['- **Capítulo:** P01', '- **Trecho:** "Parágrafo 3 do primeiro capítulo"', '- **Problema:** contra o cânone', '- **Gravidade:** erro', '- **Sugestão:** corrija']
    const fakes = await instalarClisFalsas(join(raiz, 'fakes'), {
      'claude:revisor de ato': [{ texto: ['## Veredito', 'Erro e risco.', '', '## Macro', 'ok', '', secaoDimensoes('Remi conferiu o guindaste'), '## Micro', '', ...erro, '', ...achadoDeP01('risco')].join('\n') }],
      'claude:revisor': [{ json: { edicoes: [], blockers: ['ATO-ato1-v1-01: exige reescrever a cena', 'ATO-ato1-v1-02: idem'] } }],
    })
    process.env.PATH = `${fakes.bin}:${pathOriginal}`
    const run = await reservarRun({ tipo: 'revisao-de-ato', livro: LIVRO })
    const { retorno } = await rodar(criarFuncaoRevisaoDeAto, { sessaoId: run.sessaoId, livro: LIVRO, ato: 'ato1', aplicar: true })
    expect(retorno).toMatchObject({ estado: 'esperando_autor' })
    const espera = (retorno as { espera: { pendencias: Array<{ id: string }>; riscosEGostos: Array<{ gravidade: string }> } }).espera
    expect(espera.pendencias.map((p) => p.id)).toEqual(['ATO-ato1-v1-01'])
    expect(espera.riscosEGostos.map((a) => a.gravidade)).toEqual(['risco'])
  })
})

describe('pedido do revisor de ato leva o planejamento do livro (segunda auditoria, achado 2c)', () => {
  it('o planejamento global (planning do livro.json) entra nas referências do agy', async () => {
    const { raiz, pasta, git } = await preparar({ atos: [{ id: 'ato1', ultimoCapitulo: 'P01' }] })
    const json = JSON.parse(await readFile(join(pasta, 'livro.json'), 'utf-8'))
    json.planning = [{ path: 'planejamento/REGRAS.md' }]
    await writeFile(join(pasta, 'livro.json'), JSON.stringify(json))
    await writeFile(join(pasta, 'planejamento', 'REGRAS.md'), '# Regras\n\nREGRAS-DO-LIVRO.\n')
    git('add', '-A')
    git('commit', '-q', '-m', 'planejamento')
    const parecer = ['## Veredito', 'Limpo.', '', '## Macro', 'ok', '', secaoDimensoes('Remi conferiu o guindaste'), '## Micro', '', 'Nenhum achado.'].join('\n')
    const fakes = await instalarClisFalsas(join(raiz, 'fakes'), { 'claude:revisor de ato': [{ texto: parecer }] })
    process.env.PATH = `${fakes.bin}:${pathOriginal}`
    const run = await reservarRun({ tipo: 'revisao-de-ato', livro: LIVRO })
    await rodar(criarFuncaoRevisaoDeAto, { sessaoId: run.sessaoId, livro: LIVRO, ato: 'ato1' })
    const pedido = (await fakes.chamadas()).find((c) => c.papel === 'revisor de ato')!.usuario
    expect(pedido).toContain('- planejamento/REGRAS.md: planejamento do livro')
  })
})
