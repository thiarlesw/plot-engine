// Banco SQLite do motor: arquivo `plot-motor.db` em `PLOT_DADOS_DIR`, com PRAGMA journal_mode = WAL e busy_timeout = 5000.
import { readdir } from 'node:fs/promises'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { pastaTemp } from './helpers/tmp'

afterEach(() => {
  delete process.env.PLOT_DADOS_DIR
  vi.resetModules()
})

describe('banco do motor', () => {
  it('nasce em PLOT_DADOS_DIR/plot-motor.db com WAL e busy_timeout 5000, só com tabelas plot_*', async () => {
    const dados = await pastaTemp('banco')
    process.env.PLOT_DADOS_DIR = dados
    vi.resetModules()
    const { inicializarBanco } = await import('../src/banco')
    const { prepararTabelaRuns } = await import('../src/inngest/ciclo-estado')
    const { prepararTabelaDecisoes } = await import('../src/inngest/espera-decisao')
    const plot = await inicializarBanco()
    await prepararTabelaRuns()
    await prepararTabelaDecisoes()
    expect((await plot.execute('PRAGMA journal_mode')).rows[0]!.journal_mode).toBe('wal')
    expect(Number((await plot.execute('PRAGMA busy_timeout')).rows[0]!.timeout)).toBe(5000)
    expect(await readdir(dados)).toEqual(expect.arrayContaining(['plot-motor.db']))
    const tabelas = (await plot.execute("SELECT name FROM sqlite_master WHERE type = 'table'")).rows.map((r) => String(r.name))
    expect(tabelas).toEqual(expect.arrayContaining(['plot_runs', 'plot_decisoes']))
    expect(tabelas.some((t) => t.startsWith('mastra_'))).toBe(false)
  })
})
