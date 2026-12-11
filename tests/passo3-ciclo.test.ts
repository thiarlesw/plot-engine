import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { avisosDePendenciaDeVoz, sobraSoAchadoDeVoz } from '../src/inngest/capitulo'
import { capituloDeCalibracao, lerLivro } from '../src/livro/livro'
import { criarLivro, LIVRO } from './helpers/livro'
import { pastaTemp } from './helpers/tmp'

// PLANO-PROSA-VIVA Passo 3, item 1: reescrita do zero só por achado factual; voz que sobra vira pendência à vista.
const achado = (id: string, severity: 'required' | 'optional' = 'required') => ({
  id,
  severity,
  basis: 'initial',
  evidence: { kind: 'candidate', quote: 'trecho do capítulo' },
  issue: `problema ${id}`,
  instruction: `corrija ${id}`,
})

const carta = (verdict: 'pass' | 'revise' | 'blocked', findings: unknown[], pendencias: Array<{ id: string }> = []): any => ({
  texto: 'texto',
  rodada: 2,
  noCiclo: 2,
  parecer: { chapterId: 'P02', verdict, findings, resolutions: [] },
  pendencias: pendencias.map((p) => ({ ...p, problema: '', trecho: '', motivo: 'sem edição aplicada' })),
  alteradoDepoisDoParecer: false,
  arquivos: [],
})

describe('Passo 3: o que reescreve do zero', () => {
  it('só V- required que sobra: não é motivo de reescrita do zero', () => {
    expect(sobraSoAchadoDeVoz(carta('revise', [achado('V-01'), achado('V-02')], [{ id: 'V-01' }]))).toBe(true)
  })

  it('qualquer F- required que sobra mantém a reescrita do zero', () => {
    expect(sobraSoAchadoDeVoz(carta('revise', [achado('V-01'), achado('F-01')]))).toBe(false)
  })

  it('achado sem prefixo conta como factual (caminho conservador)', () => {
    expect(sobraSoAchadoDeVoz(carta('revise', [achado('X-01')]))).toBe(false)
  })

  it('opcional de voz, pass e blocked não entram', () => {
    expect(sobraSoAchadoDeVoz(carta('revise', [achado('V-01', 'optional')]))).toBe(false)
    expect(sobraSoAchadoDeVoz(carta('pass', []))).toBe(false)
    expect(sobraSoAchadoDeVoz(carta('blocked', [achado('V-01')]))).toBe(false)
  })

  it('nota do autor pendente (AUTOR) ou pendência factual impede', () => {
    expect(sobraSoAchadoDeVoz(carta('revise', [achado('V-01')], [{ id: 'AUTOR' }]))).toBe(false)
    expect(sobraSoAchadoDeVoz(carta('revise', [achado('V-01')], [{ id: 'F-02' }]))).toBe(false)
  })

  it('a pendência de voz aparece nos avisos com id, rodadas e o problema', () => {
    const avisos = avisosDePendenciaDeVoz('P02', carta('revise', [achado('V-01')]))
    expect(avisos).toHaveLength(1)
    expect(avisos[0]).toContain('pendência de voz V-01')
    expect(avisos[0]).toContain('2 rodada(s)')
    expect(avisos[0]).toContain('problema V-01')
  })
})

// Passo 3, item 2: a intimidade em modo agente muda só a entrega; o ofício é o mesmo corpo.
describe('Passo 3: intimidade em modo agente', () => {
  it('o ofício é o mesmo e muda só a entrega (arquivo no agente, resposta na chamada única)', async () => {
    const { instrucoesIntimidade, instrucoesIntimidadeAgente } = await import('../src/papeis/intimidade')
    const corpo = instrucoesIntimidade.slice(instrucoesIntimidade.indexOf('Você expande'), instrucoesIntimidade.indexOf('## Entrega'))
    expect(corpo.length).toBeGreaterThan(5000)
    expect(instrucoesIntimidadeAgente).toContain(corpo)
    expect(instrucoesIntimidade).toContain('Responda somente com o capítulo completo em Markdown')
    expect(instrucoesIntimidadeAgente).not.toContain('Responda somente com o capítulo completo')
    expect(instrucoesIntimidadeAgente).toContain('edite o próprio `rascunho.md` com Edit')
    expect(instrucoesIntimidadeAgente).toContain('não use Write')
    expect(instrucoesIntimidadeAgente).toMatch(/^# Intimidade$/m)
  })

  it('o pedido do agente aponta os arquivos e não embute o capítulo', async () => {
    const { pedidoIntimidadeAgente, pedidoIntimidadeAgenteComErro } = await import('../src/livro/pedidos')
    const pedido = pedidoIntimidadeAgente('/tmp/pasta', 560)
    expect(pedido).toContain('/tmp/pasta/dossie.md')
    expect(pedido).toContain('/tmp/pasta/rascunho.md')
    expect(pedido).toContain('560 palavras')
    expect(pedidoIntimidadeAgenteComErro(pedido, 'a resposta encolheu')).toContain('a resposta encolheu')
  })

  it('a chamada da intimidade usa só Read, Grep, Glob e Edit', async () => {
    const { FERRAMENTAS_DA_INTIMIDADE } = await import('../src/livro/chamada')
    expect(FERRAMENTAS_DA_INTIMIDADE.split(',').sort()).toEqual(['Edit', 'Glob', 'Grep', 'Read'])
  })
})

// Passo 3, item 3: calibração do primeiro capítulo de cada narrador.
describe('Passo 3: calibração por narrador', () => {
  afterEach(() => {
    delete process.env.PLOT_LIVROS_DIR
    delete process.env.PLOT_DADOS_DIR
  })

  async function livroComPovs(mudar: (json: any) => void = () => {}) {
    const raiz = await pastaTemp('passo3-calibracao')
    process.env.PLOT_LIVROS_DIR = raiz
    process.env.PLOT_DADOS_DIR = join(raiz, 'dados')
    const { pasta } = await criarLivro(raiz)
    const arquivo = join(pasta, 'livro.json')
    const json = JSON.parse(await readFile(arquivo, 'utf-8'))
    mudar(json)
    await writeFile(arquivo, JSON.stringify(json))
    return pasta
  }

  it('narrador que já tem capítulo aceito não calibra', async () => {
    await livroComPovs()
    // P01 (Remi) tem manuscrito; P02 também é de Remi.
    expect(await capituloDeCalibracao(LIVRO, 'P02')).toEqual({ calibrar: false, pov: 'Remi' })
  })

  it('o primeiro capítulo de um narrador novo calibra', async () => {
    await livroComPovs((json) => {
      json.chapters[1].pov = 'Lior'
    })
    expect(await capituloDeCalibracao(LIVRO, 'P02')).toEqual({ calibrar: true, pov: 'Lior' })
  })

  it('a flag calibracaoPorNarrador: false desliga, e o padrão é ligada', async () => {
    await livroComPovs((json) => {
      json.chapters[1].pov = 'Lior'
    })
    expect((await lerLivro(LIVRO)).calibracaoPorNarrador).toBe(true)
    await livroComPovs((json) => {
      json.chapters[1].pov = 'Lior'
      json.calibracaoPorNarrador = false
    })
    expect(await capituloDeCalibracao(LIVRO, 'P02')).toEqual({ calibrar: false, pov: 'Lior' })
  })

  it('capítulo sem pov não calibra', async () => {
    await livroComPovs((json) => {
      delete json.chapters[1].pov
    })
    expect(await capituloDeCalibracao(LIVRO, 'P02')).toEqual({ calibrar: false })
  })
})
