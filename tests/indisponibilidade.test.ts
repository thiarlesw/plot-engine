// Marca de conta suspensa no banco SQLite, sobrevivendo ao reinício do processo, e limpeza via POST /plot/limpar-indisponibilidade.
import { createClient } from '@libsql/client'
import { chmod, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { pastaTemp } from './helpers/tmp'

beforeEach(async () => {
  process.env.PLOT_DADOS_DIR = await pastaTemp('indisp')
  vi.resetModules()
})
afterEach(() => {
  delete process.env.PLOT_DADOS_DIR
})

const chamada = (prompt: string) => ({ prompt })

describe('marca de conta suspensa', () => {
  it('fica no arquivo do banco: outro cliente, e módulos recarregados (processo novo), enxergam a marca', async () => {
    const antes = await import('../src/models/indisponibilidade')
    await antes.marcar('claude', 'account_on_hold', 403)
    await antes.marcar('claude', 'outro motivo', 401) // a primeira marca vale
    // Um cliente que não é o do motor, lendo o arquivo.
    const { urlDoBanco } = await import('../src/banco')
    const r = await createClient({ url: urlDoBanco() }).execute('SELECT cli, motivo, status_code FROM plot_indisponibilidade')
    expect(r.rows.map((l) => ({ ...l }))).toEqual([{ cli: 'claude', motivo: 'account_on_hold', status_code: 403 }])
    // Processo novo: nenhum módulo carregado, só o arquivo.
    vi.resetModules()
    const depois = await import('../src/models/indisponibilidade')
    expect(await depois.marcaDe('claude')).toMatchObject({ cli: 'claude', motivo: 'account_on_hold', statusCode: 403 })
    expect(await depois.marcaDe('agy')).toBeUndefined()
  })

  it('CLI marcada no banco não abre processo: o erro é de conta, não repetível, e a CLI falsa não registra chamada', async () => {
    const pasta = await pastaTemp('indisp-cli')
    const registro = join(pasta, 'registro')
    const comando = join(pasta, 'cli')
    await writeFile(comando, `#!/bin/sh\necho chamou >> ${registro}\necho '{"is_error":false,"result":"oi"}'\n`)
    await chmod(comando, 0o755)
    const { marcar } = await import('../src/models/indisponibilidade')
    await marcar('claude', 'account_on_hold', 403)
    // Módulos novos, como num serviço que acabou de subir.
    vi.resetModules()
    const { CliCallError, createCliModel } = await import('../src/models/cli-model')
    const modelo = createCliModel({ cli: 'claude', command: comando, args: [], modelId: 'claude/teste' })
    const erro = await Promise.resolve(modelo.gerar(chamada('oi'))).catch((e: unknown) => e)
    expect(erro).toBeInstanceOf(CliCallError)
    expect((erro as InstanceType<typeof CliCallError>).statusCode).toBe(403)
    expect((erro as InstanceType<typeof CliCallError>).isRetryable).toBe(false)
    await expect(readFile(registro, 'utf-8')).rejects.toThrow(/ENOENT/)
    // O agy, que não está marcado, é chamado.
    const outra = createCliModel({ cli: 'agy', command: comando, args: [], modelId: 'agy/teste' })
    await Promise.resolve(outra.gerar(chamada('oi'))).catch(() => undefined)
    expect(await readFile(registro, 'utf-8')).toBe('chamou\n')
  })

  it('modelo sem marca de conta (segundo leitor): 401 não grava marca e marca antiga não o impede de chamar', async () => {
    const pasta = await pastaTemp('indisp-sem-marca')
    const registro = join(pasta, 'registro')
    const comando = join(pasta, 'cli')
    await writeFile(comando, `#!/bin/sh\necho chamou >> ${registro}\necho '{"event":"result","result":{"status":"ERROR","error":"authentication_failed"}}'\nexit 3\n`)
    await chmod(comando, 0o755)
    const { marcar, marcaDe } = await import('../src/models/indisponibilidade')
    const { CliCallError, createCliModel } = await import('../src/models/cli-model')
    const sem = createCliModel({ cli: 'agy', command: comando, args: [], modelId: 'agy/teste', semMarcaDeConta: true })
    const erro = await Promise.resolve(sem.gerar(chamada('oi'))).catch((e: unknown) => e)
    expect(CliCallError.isInstance(erro)).toBe(true)
    expect((erro as InstanceType<typeof CliCallError>).statusCode).toBe(401)
    expect(await marcaDe('agy')).toBeUndefined()
    // Com marca antiga no banco, o modelo sem marca ainda abre o processo (cada ato tenta o agy de novo)...
    await marcar('agy', 'authentication_failed', 401)
    await Promise.resolve(sem.gerar(chamada('oi'))).catch(() => undefined)
    expect(await readFile(registro, 'utf-8')).toBe('chamou\nchamou\n')
    // ...e o modelo comum continua barrado por ela.
    const comum = createCliModel({ cli: 'agy', command: comando, args: [], modelId: 'agy/teste' })
    await Promise.resolve(comum.gerar(chamada('oi'))).catch(() => undefined)
    expect(await readFile(registro, 'utf-8')).toBe('chamou\nchamou\n')
  })

  it('POST /plot/limpar-indisponibilidade libera a CLI; CLI inválida volta 400 em português', async () => {
    const { marcar, marcaDe } = await import('../src/models/indisponibilidade')
    const { criarAppHono } = await import('../src/inngest/servidor')
    await marcar('claude', 'account_on_hold', 403)
    const app = criarAppHono()
    const post = async (corpo: string) => {
      const r = await app.request('/plot/limpar-indisponibilidade', {
        method: 'POST',
        headers: { host: '127.0.0.1:4112', 'content-type': 'application/json' },
        body: corpo,
      })
      return { status: r.status, corpo: (await r.json()) as Record<string, unknown> }
    }
    const invalida = await post('{"cli":"gemini"}')
    expect(invalida.status).toBe(400)
    expect(String(invalida.corpo.mensagem)).toContain('Informe a CLI')
    expect(String(invalida.corpo.mensagem)).toContain('claude')
    expect(await marcaDe('claude')).toBeDefined()
    expect(await post('não json')).toMatchObject({ status: 400 })
    expect(await post('{"cli":"claude"}')).toEqual({ status: 200, corpo: { limpada: true, mensagem: 'CLI claude liberada.' } })
    expect(await marcaDe('claude')).toBeUndefined()
    expect((await post('{"cli":"claude"}')).corpo.limpada).toBe(false)
  })
})
