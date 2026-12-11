// Verifica que o servidor HTTP do motor expõe somente as rotas do contrato (/plot/*) e responde 404 para rotas removidas
// (sondas da Fase 1 e o antigo `serve` do Inngest em /api/inngest, trocado pelo `connect`).
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { criarAppHono } from '../src/inngest/servidor'
import { pastaTemp } from './helpers/tmp'

beforeEach(async () => {
  process.env.PLOT_DADOS_DIR = await pastaTemp('rotas-motor')
})

afterEach(() => {
  delete process.env.PLOT_DADOS_DIR
})

const chamar = async (metodo: string, caminho: string, body?: string) => {
  const app = criarAppHono()
  const r = await app.request(caminho, {
    method: metodo,
    headers: { host: '127.0.0.1:4112', ...(metodo === 'GET' ? {} : { 'content-type': 'application/json' }) },
    body: metodo === 'GET' ? undefined : (body ?? '{}'),
  })
  const texto = await r.text()
  return { status: r.status, texto }
}

describe('rotas do motor Inngest', () => {
  it.each([
    ['POST', '/api/agents/escritor/generate'],
    ['GET', '/api/agents'],
    ['GET', '/api/workflows'],
    ['POST', '/api/workflows/capitulo/create-run'],
    ['POST', '/api/workflows/capitulo/start'],
    ['POST', '/api/workflows/capitulo/time-travel'],
    ['POST', '/api/workflows/revisao-de-ato/start'],
    ['POST', '/api/observability/traces/query'],
    ['POST', '/sonda/decidir'],
    ['POST', '/sonda/retomar'],
    ['GET', '/sonda/marcador/x'],
    ['POST', '/rota-futura'],
    ['GET', '/api/inngest'],
    ['PUT', '/api/inngest'],
    ['POST', '/api/inngest'],
  ])('%s %s responde 404 (não existe no motor novo)', async (metodo, caminho) => {
    const r = await chamar(metodo, caminho)
    expect(r.status).toBe(404)
  })

  it('rotas próprias /plot/* respondem na porta 4112 com mensagens em português', async () => {
    const saude = await chamar('GET', '/plot/saude')
    expect(saude.status).toBe(200)
    // Sem `connect` aberto (teste de unidade), a saúde diz que a app não está ligada ao Inngest.
    expect(JSON.parse(saude.texto).conexaoInngest).toBe('DESCONECTADA')
    expect((await chamar('GET', '/health')).status).toBe(200)
    expect((await chamar('GET', '/plot/runs')).status).toBe(200)

    const decidir = await chamar('POST', '/plot/decidir')
    expect(decidir.status).toBe(400)
    expect(JSON.parse(decidir.texto).mensagem).toContain('Informe o livro')

    const limpar = await chamar('POST', '/plot/limpar-indisponibilidade')
    expect(limpar.status).toBe(400)
    expect(JSON.parse(limpar.texto).mensagem).toContain('Informe a CLI')

    const cap = await chamar('POST', '/plot/capitulos')
    expect(cap.status).toBe(400)

    const ato = await chamar('POST', '/plot/revisoes-de-ato')
    expect(ato.status).toBe(400)
  })
})
