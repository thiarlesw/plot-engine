// Cota esgotada com o envelope real de `claude -p --output-format json`: o horário do reset precisa chegar ao leitor
// (inngest/reinicio-da-cota.ts) mesmo quando o texto está no fim do envelope, só no stderr ou em campo aninhado.
// CLI falsa de shell; sem Inngest, sem CLI real; relógio simulado só para Date.
import { chmod, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { clienteDoBanco } from '../src/banco'
import { passoPago, type StepComEspera } from '../src/inngest/espera-de-cota'
import { createCliModel } from '../src/models/cli-model'
import { pastaTemp } from './helpers/tmp'

// 11/12/2026 02:25 em São Paulo (UTC-3) = 05:25Z. Reset 2:50am = 05:50Z, mais 2 minutos de margem.
const AGORA = new Date('2026-12-11T05:25:00.000Z')
const ESPERADO = '2026-12-11T05:52:00.000Z'
const FRASE = "You've hit your 5-hour limit · resets 2:50am (America/Sao_Paulo)"

beforeEach(async () => {
  process.env.PLOT_DADOS_DIR = await pastaTemp('cota-envelope')
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(AGORA)
})
afterEach(() => {
  vi.useRealTimers()
  delete process.env.PLOT_DADOS_DIR
})

const usage = { input_tokens: 0, cache_creation_input_tokens: 0, cache_read_input_tokens: 0, output_tokens: 0, server_tool_use: { web_search_requests: 0 }, service_tier: 'standard' }

/** Envelope de erro com o `result` DEPOIS de um `usage` longo: o motivo antigo (500 caracteres do JSON) perdia o texto. */
function envelope(extra: Record<string, unknown>, sobrescrever: Record<string, unknown> = {}): string {
  return JSON.stringify({
    duration_ms: 1,
    duration_api_ms: 0,
    num_turns: 1,
    stop_reason: 'stop_sequence',
    session_id: 'x',
    total_cost_usd: 0,
    usage: { ...usage, iterations: Array.from({ length: 12 }, () => usage) },
    modelUsage: {},
    permission_denials: [],
    ...extra,
    ...sobrescrever,
  }).replace('{', '{"type":"result","subtype":"success","is_error":true,')
}

async function cliFalsa(corpo: string): Promise<string> {
  const pasta = await pastaTemp('cli-cota')
  const caminho = join(pasta, 'cli')
  await writeFile(caminho, `#!/bin/sh\n${corpo}\n`)
  await chmod(caminho, 0o755)
  return caminho
}

async function arquivo(nome: string, conteudo: string): Promise<string> {
  const caminho = join(await pastaTemp('saida-cota'), nome)
  await writeFile(caminho, conteudo)
  return caminho
}

/** Roda a CLI falsa por `passoPago`: 429 na primeira chamada, depois `ok`; devolve o que dormiu e o `cota_info` gravado. */
async function rodar(saida: { stdout?: string; stderr?: string; code: number }) {
  const so = saida.stdout === undefined ? '' : `cat '${await arquivo('out', saida.stdout)}'\n`
  const se = saida.stderr === undefined ? '' : `cat '${await arquivo('err', saida.stderr)}' >&2\n`
  const comando = await cliFalsa(`cat >/dev/null\n${so}${se}exit ${saida.code}`)
  const modelo = createCliModel({ cli: 'claude', command: comando, args: [], modelId: 'claude/teste' })
  const { registrarSessao } = await import('../src/inngest/ciclo-estado')
  await registrarSessao('sessao-env', 'livro-x')
  const banco = clienteDoBanco()
  const memo = new Map<string, unknown>()
  const dormiu: Date[] = []
  let info: { motivo: string; ate: string; origem: string; tentativa: number; bruto?: { stdout: string; stderr: string } } | undefined
  const step: StepComEspera = {
    run: async (id, fn) => {
      if (!memo.has(id)) memo.set(id, await fn())
      return memo.get(id) as never
    },
    waitForEvent: async (_id, opts) => {
      dormiu.push(new Date(opts.timeout))
      const l = await banco.execute({ sql: 'SELECT cota_info FROM plot_runs WHERE sessao_id = ?', args: ['sessao-env'] })
      info = JSON.parse(String(l.rows[0]?.cota_info))
    },
  }
  let chamadas = 0
  await passoPago({
    step,
    stepId: 'audita',
    sessaoId: 'sessao-env',
    fn: async () => {
      if (chamadas++ === 0) return modelo.gerar({ prompt: 'p' })
      return { texto: 'ok' } as never
    },
  })
  return { dormiu, info: info! }
}

describe('cota no envelope do claude -p --output-format json', () => {
  it('código 1, result no fim do envelope: lê o horário e grava a frase da CLI como motivo', async () => {
    const { dormiu, info } = await rodar({ stdout: envelope({ api_error_status: 429, result: FRASE }), code: 1 })
    expect(dormiu[0].toISOString()).toBe(ESPERADO)
    expect(info.origem).toBe('texto')
    expect(info.motivo).toBe(FRASE)
    expect(info.motivo).not.toMatch(/^\s*\{/)
  })

  it('código 0 com is_error (o envelope do enunciado): mesmo resultado', async () => {
    const { dormiu, info } = await rodar({ stdout: envelope({ result: FRASE }), code: 0 })
    expect(dormiu[0].toISOString()).toBe(ESPERADO)
    expect(info.origem).toBe('texto')
    expect(info.motivo).toContain(FRASE)
  })

  it('envelope sem texto e o horário só no stderr', async () => {
    const { dormiu, info } = await rodar({ stdout: envelope({ api_error_status: 429, result: '' }), stderr: `${FRASE}\n`, code: 1 })
    expect(dormiu[0].toISOString()).toBe(ESPERADO)
    expect(info.origem).toBe('texto')
    expect(info.bruto?.stderr).toContain('resets 2:50am')
  })

  it('stdout que nem é JSON, texto no stderr', async () => {
    const { dormiu, info } = await rodar({ stdout: '', stderr: `Error: ${FRASE}\n`, code: 1 })
    expect(dormiu[0].toISOString()).toBe(ESPERADO)
    expect(info.motivo).toContain('5-hour limit')
  })

  it('texto em campo aninhado (errors[].message e error.message)', async () => {
    for (const extra of [
      { api_error_status: 429, result: '', errors: [{ message: FRASE }] },
      { api_error_status: 429, result: '', error: { type: 'rate_limit_error', message: FRASE } },
      { api_error_status: 429, result: '', detalhe: { mensagem: { texto: FRASE } } }, // campo com nome desconhecido
    ]) {
      const { dormiu, info } = await rodar({ stdout: envelope(extra), code: 1 })
      expect(dormiu.at(-1)!.toISOString()).toBe(ESPERADO)
      expect(info.origem).toBe('texto')
    }
  })

  it('resetsAt estruturado (epoch em segundos) vale mais que o texto', async () => {
    const reset = Math.floor(AGORA.getTime() / 1000) + 3 * 3600
    const { dormiu, info } = await rodar({
      stdout: envelope({ api_error_status: 429, result: FRASE, rate_limit_info: { status: 'rejected', resetsAt: reset } }),
      code: 1,
    })
    expect(dormiu[0].toISOString()).toBe(new Date(reset * 1000 + 2 * 60_000).toISOString())
    expect(info.origem).toBe('resetsAt')
  })

  it('grava `bruto` (stdout e stderr da chamada que deu 429) com no máximo 2000 caracteres cada', async () => {
    const { info } = await rodar({ stdout: envelope({ api_error_status: 429, result: FRASE }, { enchimento: 'z'.repeat(6000) }), stderr: 'w'.repeat(5000), code: 1 })
    expect(info.bruto!.stdout.length).toBe(2000)
    expect(info.bruto!.stderr.length).toBe(2000)
    expect(info.bruto!.stdout.startsWith('{"type":"result"')).toBe(true)
  })

  it('cota sem horário em lugar nenhum: backoff de 15 minutos, motivo ainda legível', async () => {
    const { dormiu, info } = await rodar({ stdout: envelope({ api_error_status: 429, result: 'API Error: 429 rate limit exceeded' }), code: 1 })
    expect(dormiu[0].toISOString()).toBe(new Date(AGORA.getTime() + 15 * 60_000).toISOString())
    expect(info.origem).toBe('backoff')
    expect(info.motivo).toContain('429 rate limit exceeded')
  })
})
