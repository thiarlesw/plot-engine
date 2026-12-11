// Consumo real de cada chamada: a CLI falsa devolve `usage` e `total_cost_usd` como o claude, o recibo grava na coluna
// `consumo` e a rota /plot/livros/:livro/consumo soma por capítulo e por papel. Sem portas: usa só o app Hono em memória.
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { clienteDoBanco } from '../src/banco'
import { criarAppHono } from '../src/inngest/servidor'
import { iniciarOuObterCiclo } from '../src/inngest/ciclo-estado'
import { chamarTextoBruto } from '../src/livro/chamada'
import { pagarUmaVez } from '../src/recibo'
import { instalarClisFalsas } from './helpers/fake'
import { pastaTemp } from './helpers/tmp'

const pathOriginal = process.env.PATH
beforeEach(async () => {
  process.env.PLOT_DADOS_DIR = await pastaTemp('consumo')
})
afterEach(() => {
  delete process.env.PLOT_DADOS_DIR
  process.env.PATH = pathOriginal
})

const consumoRota = async (livro: string) => {
  const r = await criarAppHono().request(`/plot/livros/${livro}/consumo`, { headers: { host: '127.0.0.1:4112' } })
  return { status: r.status, corpo: (await r.json()) as Record<string, any> }
}

describe('consumo das chamadas', () => {
  it('grava o usage do claude no recibo e a rota soma por capítulo e por papel', async () => {
    const fakes = await instalarClisFalsas(join(process.env.PLOT_DADOS_DIR!, 'fakes'), {
      'claude:escritor': [
        { texto: 'um', usage: { input_tokens: 10, cache_creation_input_tokens: 200, cache_read_input_tokens: 3000, output_tokens: 50 }, custo: 0.5 },
        { texto: 'dois', usage: { input_tokens: 1, cache_creation_input_tokens: 2, cache_read_input_tokens: 3, output_tokens: 4 }, custo: 0.25 },
      ],
      'claude:auditor': [{ texto: 'tres' }],
    })
    process.env.PATH = `${fakes.bin}:${pathOriginal}`
    await iniciarOuObterCiclo('sessao-p01', 'livro-x', undefined, 1, 1)
    await iniciarOuObterCiclo('sessao-p02', 'livro-x', undefined, 1, 1)
    await iniciarOuObterCiclo('sessao-outro', 'livro-y', undefined, 1, 1)
    const banco = clienteDoBanco()
    await banco.execute("UPDATE plot_runs SET capitulo = 'P01' WHERE sessao_id = 'sessao-p01'")
    await banco.execute("UPDATE plot_runs SET capitulo = 'P02' WHERE sessao_id IN ('sessao-p02', 'sessao-outro')")

    await chamarTextoBruto(undefined, { run: 'sessao-p01', step: 'escrever', efeito: 'escrever', rodada: 0, papel: 'escritor' }, 'a')
    await chamarTextoBruto(undefined, { run: 'sessao-p02', step: 'escrever', efeito: 'escrever', rodada: 0, papel: 'escritor' }, 'b')
    await chamarTextoBruto(undefined, { run: 'sessao-p02', step: 'auditar', efeito: 'auditar', rodada: 0, papel: 'auditor' }, 'c')

    const linha = await banco.execute("SELECT consumo FROM plot_recibos WHERE run = 'sessao-p01'")
    expect(JSON.parse(String(linha.rows[0]!.consumo))).toEqual({
      modelo: 'claude/opus-high',
      input_tokens: 10,
      cache_creation_input_tokens: 200,
      cache_read_input_tokens: 3000,
      output_tokens: 50,
      total_cost_usd: 0.5,
    })

    const { status, corpo } = await consumoRota('livro-x')
    expect(status).toBe(200)
    expect(corpo.porCapitulo.P01).toMatchObject({ chamadas: 1, inputTokens: 10, cacheCriado: 200, cacheLido: 3000, outputTokens: 50, custoUsd: 0.5 })
    // P02: o escritor (1, 2, 3, 4, 0.25) e o auditor com o usage padrão da CLI falsa (10, 200, 3000, 50, 0.0123).
    expect(corpo.porCapitulo.P02).toMatchObject({ chamadas: 2, inputTokens: 11, cacheCriado: 202, cacheLido: 3003, outputTokens: 54 })
    expect(corpo.porCapitulo.P02.custoUsd).toBeCloseTo(0.2623)
    expect(corpo.porPapel.escritor).toMatchObject({ chamadas: 2, inputTokens: 11, outputTokens: 54, custoUsd: 0.75 })
    expect(corpo.porPapel.auditor).toMatchObject({ chamadas: 1, cacheLido: 3000 })
    expect(corpo.total).toMatchObject({ chamadas: 3, chamadasSemConsumo: 0, inputTokens: 21, cacheCriado: 402, cacheLido: 6003, outputTokens: 104 })
    expect(corpo.total.custoUsd).toBeCloseTo(0.7623)
    expect(Object.keys(corpo.porPapel)).not.toContain('registrador')
  })

  it('banco antigo sem a coluna consumo: ganha a coluna, o recibo antigo fica null e entra como sem consumo', async () => {
    const banco = clienteDoBanco()
    await banco.execute('CREATE TABLE plot_recibos (chave TEXT PRIMARY KEY, run TEXT NOT NULL, step TEXT NOT NULL, efeito TEXT NOT NULL, rodada INTEGER NOT NULL, papel TEXT NOT NULL, texto TEXT NOT NULL, objeto TEXT, criado_em TEXT NOT NULL, valido INTEGER NOT NULL DEFAULT 1)')
    await banco.execute("INSERT INTO plot_recibos VALUES ('antigo', 'sessao-a', 's', 'e', 0, 'escritor', 't', NULL, '2026-01-01', 1)")
    await iniciarOuObterCiclo('sessao-a', 'livro-z', undefined, 1, 1)

    await pagarUmaVez({ run: 'sessao-a', step: 's2', efeito: 'e2', rodada: 0, papel: 'auditor', prompt: 'p' }, async () => ({ texto: 'ok', consumo: { input_tokens: 5, output_tokens: 7 } }))
    await pagarUmaVez({ run: 'sessao-a', step: 's3', efeito: 'e3', rodada: 0, papel: 'auditor', prompt: 'p' }, async () => ({ texto: 'sem' }))

    const colunas = await banco.execute('PRAGMA table_info(plot_recibos)')
    expect(colunas.rows.map((c) => c.name)).toContain('consumo')
    const todos = await banco.execute('SELECT chave, consumo FROM plot_recibos ORDER BY criado_em')
    expect(todos.rows.filter((r) => r.consumo === null)).toHaveLength(2)

    const { corpo } = await consumoRota('livro-z')
    expect(corpo.total).toMatchObject({ chamadas: 3, chamadasSemConsumo: 2, inputTokens: 5, outputTokens: 7 })
  })

  it('livro sem recibos devolve zeros', async () => {
    const { status, corpo } = await consumoRota('nenhum')
    expect(status).toBe(200)
    expect(corpo).toMatchObject({ livro: 'nenhum', porCapitulo: {}, porPapel: {}, total: { chamadas: 0, custoUsd: 0 } })
  })
})
