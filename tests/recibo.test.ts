import { readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { clienteDoBanco } from '../src/banco'
import { chaveDoRecibo, invalidarRecibo, pagarUmaVez, procurarRecibo, type PedidoPago } from '../src/recibo'
import { pastaTemp } from './helpers/tmp'

const base: PedidoPago = { run: 'run-1', step: 'revisar', efeito: 'revisar:tentativa-1', rodada: 0, papel: 'revisor', prompt: 'texto do pedido' }
let dados = ''

beforeEach(async () => {
  dados = await pastaTemp('recibo')
  process.env.PLOT_DADOS_DIR = dados
})
afterEach(() => {
  delete process.env.PLOT_DADOS_DIR
})

describe('recibo da chamada paga', () => {
  it('a chave muda com cada campo do pedido e é a mesma para o mesmo pedido', () => {
    const chave = chaveDoRecibo(base)
    expect(chaveDoRecibo({ ...base })).toBe(chave)
    for (const outro of [{ run: 'run-2' }, { step: 'auditar' }, { efeito: 'revisar:tentativa-2' }, { rodada: 1 }, { papel: 'auditor' }, { prompt: 'outro texto' }]) {
      expect(chaveDoRecibo({ ...base, ...outro })).not.toBe(chave)
    }
  })

  it('a segunda vez com o mesmo pedido vem do recibo e não chama o modelo', async () => {
    let chamadas = 0
    const chamar = async () => {
      chamadas++
      return { texto: `resposta ${chamadas}`, objeto: { n: chamadas } }
    }
    const primeira = await pagarUmaVez(base, chamar)
    const segunda = await pagarUmaVez(base, chamar)
    expect(chamadas).toBe(1)
    expect(primeira).toMatchObject({ texto: 'resposta 1', doRecibo: false })
    expect(segunda).toEqual({ texto: 'resposta 1', objeto: { n: 1 }, doRecibo: true, chave: chaveDoRecibo(base) })
    await pagarUmaVez({ ...base, prompt: 'outro' }, chamar)
    expect(chamadas).toBe(2)
  })

  it('quando o modelo falha nada é gravado e a próxima tentativa chama de novo', async () => {
    await expect(pagarUmaVez(base, async () => Promise.reject(new Error('cota')))).rejects.toThrow('cota')
    expect((await clienteDoBanco().execute('SELECT count(*) AS n FROM plot_recibos')).rows[0]!.n).toBe(0)
    let chamadas = 0
    await pagarUmaVez(base, async () => ({ texto: String(++chamadas) }))
    expect(chamadas).toBe(1)
  })

  it('grava no banco do motor, na tabela plot_recibos, e não em arquivo: um registro por pedido, com o objeto', async () => {
    await pagarUmaVez(base, async () => ({ texto: 'ok', objeto: { a: [1, 2] } }))
    const r = await clienteDoBanco().execute('SELECT chave, run, step, efeito, rodada, papel, texto, objeto FROM plot_recibos')
    expect(r.rows).toHaveLength(1)
    expect(r.rows[0]).toMatchObject({ chave: chaveDoRecibo(base), run: 'run-1', step: 'revisar', efeito: 'revisar:tentativa-1', rodada: 0, papel: 'revisor', texto: 'ok', objeto: '{"a":[1,2]}' })
    expect(await readdir(dados)).toEqual(expect.arrayContaining(['plot-motor.db']))
    expect(await readdir(dados)).not.toContain('recibos')
  })

  it('o recibo sobrevive a um processo novo: outro cliente no mesmo arquivo encontra o que foi pago', async () => {
    await pagarUmaVez(base, async () => ({ texto: 'pago antes da queda' }))
    // Um processo novo abre o arquivo de novo: aqui, um cliente que não é o do módulo.
    const { createClient } = await import('@libsql/client')
    const outro = createClient({ url: `file:${join(dados, 'plot-motor.db')}` })
    const r = await outro.execute('SELECT texto FROM plot_recibos')
    expect(r.rows.map((l) => l.texto)).toEqual(['pago antes da queda'])
    outro.close()
  })

  it('auditoria cega 3, D3: a resposta inválida fica guardada e não é reaproveitada; a nova entra no lugar dela', async () => {
    let chamadas = 0
    const chamar = async () => ({ texto: `resposta ${++chamadas}` })
    const primeira = await pagarUmaVez(base, chamar)
    await invalidarRecibo(primeira.chave)
    expect(await procurarRecibo(base)).toMatchObject({ texto: 'resposta 1', valido: false })
    const segunda = await pagarUmaVez(base, chamar)
    expect(segunda).toMatchObject({ texto: 'resposta 2', doRecibo: false })
    expect(chamadas).toBe(2)
    expect(await procurarRecibo(base)).toMatchObject({ texto: 'resposta 2', valido: true })
    expect((await pagarUmaVez(base, chamar)).doRecibo).toBe(true)
    const r = await clienteDoBanco().execute('SELECT texto, valido FROM plot_recibos ORDER BY rowid')
    expect(r.rows.map((l) => [l.texto, l.valido])).toEqual([['resposta 1', 0], ['resposta 2', 1]])
  })

  it('banco criado antes da coluna `valido`: ganha a coluna e o recibo antigo continua valendo', async () => {
    const { createClient } = await import('@libsql/client')
    const antigo = createClient({ url: `file:${join(dados, 'plot-motor.db')}` })
    await antigo.execute('CREATE TABLE plot_recibos (chave TEXT PRIMARY KEY, run TEXT NOT NULL, step TEXT NOT NULL, efeito TEXT NOT NULL, rodada INTEGER NOT NULL, papel TEXT NOT NULL, texto TEXT NOT NULL, objeto TEXT, criado_em TEXT NOT NULL)')
    await antigo.execute({ sql: 'INSERT INTO plot_recibos VALUES (?, ?, ?, ?, ?, ?, ?, NULL, ?)', args: [chaveDoRecibo(base), 'run-1', 'revisar', base.efeito, 0, 'revisor', 'pago no banco antigo', new Date().toISOString()] })
    antigo.close()
    let chamadas = 0
    const r = await pagarUmaVez(base, async () => ({ texto: String(++chamadas) }))
    expect(r).toMatchObject({ texto: 'pago no banco antigo', doRecibo: true })
    expect(chamadas).toBe(0)
  })
})
