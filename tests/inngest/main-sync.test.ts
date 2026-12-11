import { createAdaptorServer } from '@hono/node-server'
import { Hono } from 'hono'
import type { Server } from 'node:http'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { estadoDaConexaoInngest, fecharConexaoInngest, ligarAoInngest } from '../../src/inngest/conexao'
import { fecharServidorRapidamente } from '../../src/main'

describe('ligarAoInngest (src/inngest/conexao.ts): connect no lugar do serve + PUT de sincronização', () => {
  afterEach(async () => {
    vi.restoreAllMocks()
    await fecharConexaoInngest()
  })

  it('tenta ligar por pelo menos 60 s por padrão e registra erro em português ao falhar', async () => {
    const setTimeoutSpy = vi.spyOn(globalThis, 'setTimeout').mockImplementation(((fn: (...args: unknown[]) => void) => {
      fn()
      return 0 as unknown as NodeJS.Timeout
    }) as typeof setTimeout)
    const conectar = vi.fn().mockRejectedValue(new Error('ECONNREFUSED'))
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {})

    const ok = await ligarAoInngest({ conectar })

    expect(ok).toBe(false)
    const atrasos = setTimeoutSpy.mock.calls.map((c) => Number(c[1] ?? 0))
    const totalMs = atrasos.reduce((a, b) => a + b, 0)
    expect(totalMs).toBeGreaterThanOrEqual(60_000)
    expect(conectar).toHaveBeenCalledTimes(120)
    expect(logSpy).not.toHaveBeenCalled()
    expect(errSpy).toHaveBeenCalledTimes(1)
    const mensagem = String(errSpy.mock.calls[0]?.[0] ?? '')
    expect(mensagem).toContain('inngest-conexao-falhou')
    expect(mensagem).toMatch(/Não foi possível ligar.*120 tentativas/i)
    expect(estadoDaConexaoInngest()).toBe('DESCONECTADA')
  })

  it('liga na segunda tentativa, expõe o estado da conexão e fecha no encerramento', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {})
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const close = vi.fn().mockResolvedValue(undefined)
    const conectar = vi
      .fn()
      .mockRejectedValueOnce(new Error('ECONNREFUSED'))
      .mockResolvedValueOnce({ state: 'ACTIVE', close })

    expect(await ligarAoInngest({ conectar, atrasoMs: 0 })).toBe(true)
    expect(conectar).toHaveBeenCalledTimes(2)
    expect(estadoDaConexaoInngest()).toBe('ACTIVE')
    await fecharConexaoInngest()
    expect(close).toHaveBeenCalledTimes(1)
    expect(estadoDaConexaoInngest()).toBe('DESCONECTADA')
  })

  it('fecharServidorRapidamente encerra sem esperar requisição HTTP longa em voo', async () => {
    const app = new Hono()
    let requisicaoAberta = false
    app.get('/lenta', () => {
      requisicaoAberta = true
      return new Promise<Response>(() => {})
    })
    const servidor = createAdaptorServer({ fetch: app.fetch }) as Server
    await new Promise<void>((resolve) => servidor.listen(0, '127.0.0.1', () => resolve()))
    const addr = servidor.address() as { port: number }
    const reqP = fetch(`http://127.0.0.1:${addr.port}/lenta`).catch(() => {})
    while (!requisicaoAberta) await new Promise((r) => setTimeout(r, 10))

    const inicio = Date.now()
    await fecharServidorRapidamente(servidor)
    await reqP
    expect(Date.now() - inicio).toBeLessThan(1_000)
  })
})
