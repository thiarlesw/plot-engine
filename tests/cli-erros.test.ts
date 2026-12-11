// Auditoria cega, itens 4 e 5: erro de CLI classificado pela saída (EPIPE e stderr com aviso) e chaves de API que não
// chegam às CLIs de assinatura. Sem modelo: scripts de shell no lugar das CLIs.
import { chmod, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { criarModeloDoAgy } from '../src/models/agy'
import { claudeOpusMedioModel } from '../src/models/claude'
import { CliCallError, createCliModel, CHAVES_DE_API_RETIRADAS } from '../src/models/cli-model'
import { marcaDe } from '../src/models/indisponibilidade'

import { pagarUmaVez, procurarRecibo } from '../src/recibo'
import { pastaTemp } from './helpers/tmp'

const agyModel = criarModeloDoAgy({ exigirCwd: false })
// A marca de conta vai para o banco: cada teste usa uma pasta de dados própria.
beforeEach(async () => {
  process.env.PLOT_DADOS_DIR = await pastaTemp('cli-dados')
})
afterEach(() => {
  delete process.env.PLOT_DADOS_DIR
})

const chamada = (prompt: string) => ({ prompt })

async function script(corpo: string): Promise<string> {
  const pasta = await pastaTemp('cli')
  const caminho = join(pasta, 'cli')
  await writeFile(caminho, `#!/bin/sh\n${corpo}\n`)
  await chmod(caminho, 0o755)
  return caminho
}

async function erroDe(promessa: PromiseLike<unknown>): Promise<Error> {
  try {
    await promessa
  } catch (erro) {
    return erro as Error
  }
  throw new Error('a chamada deveria ter falhado')
}

const QUOTA_CLAUDE = `{"is_error":true,"error":"rate_limit","result":"429 quota exceeded"}`
const QUOTA_AGY = `AGY_ERROR: {"status":"RESOURCE_EXHAUSTED","error_code":429,"retryable":true}`

describe('EPIPE: a CLI falhou sem ler o prompt grande', () => {
  // O prompt tem 8 MB; o pipe do SO guarda 64 KB, então a escrita só termina depois de a CLI sair, com EPIPE.
  const grande = 'x'.repeat(8 * 1024 * 1024)

  it('cota no stdout com código 1: vira erro de cota (429), e não o EPIPE', async () => {
    const comando = await script(`echo '${QUOTA_CLAUDE}'\nexit 1`)
    const modelo = createCliModel({ cli: 'claude', command: comando, args: [], modelId: 'claude/teste' })
    const erro = await erroDe(modelo.gerar(chamada(grande)))
    expect(erro).toBeInstanceOf(CliCallError)
    expect((erro as CliCallError).statusCode).toBe(429)
    expect(erro.message).not.toMatch(/EPIPE/)
  })

  it('conta suspensa no stdout com código 1: erro de conta (403), marcado, e não o EPIPE', async () => {
    const comando = await script(`echo '{"is_error":true,"error":"account_on_hold","result":"account_on_hold"}'\nexit 1`)
    const modelo = createCliModel({ cli: 'claude', command: comando, args: [], modelId: 'claude/teste' })
    const erro = await erroDe(modelo.gerar(chamada(grande)))
    expect((erro as CliCallError).statusCode).toBe(403)
    expect(await marcaDe('claude')).toBeDefined()
  })

  it('código 1 só com texto no stderr: a mensagem da CLI chega, e não o EPIPE', async () => {
    const comando = await script(`echo 'falha interna da CLI' >&2\nexit 1`)
    const modelo = createCliModel({ cli: 'claude', command: comando, args: [], modelId: 'claude/teste' })
    const erro = await erroDe(modelo.gerar(chamada(grande)))
    expect(erro.message).toContain('falha interna da CLI')
  })
})

describe('código de saída diferente de zero: o envelope estruturado vale mais que o stderr', () => {
  const aviso = `echo 'warning: could not load credential cache' >&2`

  it.each([
    ['claude', claudeOpusMedioModel, `echo '${QUOTA_CLAUDE}'`, 1],
    ['agy', agyModel, `echo '${QUOTA_AGY}'\necho '{"event":"result","result":{"status":"ERROR","response":"","error":"Individual quota reached"}}'`, 3],
  ] as const)('%s: cota no stdout e aviso com a palavra credential no stderr é cota (429), não conta', async (cli, modelo, saida, codigo) => {
    const comando = await script(`${aviso}\n${saida}\nexit ${codigo}`)
    const proprio = createCliModel({ cli, command: comando, args: [], modelId: `${cli}/teste`, encodeInput: cli === 'agy' ? (p) => `${JSON.stringify({ event: 'user', message: { content: p } })}\n` : undefined })
    const erro = await erroDe(proprio.gerar(chamada('oi')))
    expect(erro).toBeInstanceOf(CliCallError)
    expect((erro as CliCallError).statusCode).toBe(429)
    expect(await marcaDe(cli)).toBeUndefined()
    expect(modelo.provider).toBe(`plot/${cli}`)
  })

  it('sem envelope reconhecido, o stdout e o stderr são classificados juntos', async () => {
    const comando = await script(`echo 'aviso qualquer'\necho 'Not logged in' >&2\nexit 1`)
    const modelo = createCliModel({ cli: 'claude', command: comando, args: [], modelId: 'claude/teste' })
    const erro = await erroDe(modelo.gerar(chamada('oi')))
    expect((erro as CliCallError).statusCode).toBe(401)
    expect(erro.message).toContain('aviso qualquer')
  })

  it('erro comum continua sendo erro comum, com o texto da CLI', async () => {
    const comando = await script(`echo 'warning: algo' >&2\necho 'quebrou por outro motivo'\nexit 2`)
    const modelo = createCliModel({ cli: 'claude', command: comando, args: [], modelId: 'claude/teste' })
    const erro = await erroDe(modelo.gerar(chamada('oi')))
    expect(erro).not.toBeInstanceOf(CliCallError)
    expect(erro.message).toContain('quebrou por outro motivo')
  })
})

describe('auditoria cega 2, item 5: "429" na prosa não é cota, e a conta só se marca por campo', () => {
  const nova = (cli: 'claude' | 'agy', comando: string) =>
    createCliModel({ cli, command: comando, args: [], modelId: `${cli}/teste`, encodeInput: cli === 'agy' ? (p) => `${JSON.stringify({ event: 'user', message: { content: p } })}\n` : undefined })

  it('código de saída 1 com 429 só em número solto, duração e id: erro comum, sem marca', async () => {
    const comando = await script(`echo 'falha em 1429 itens; levou 429ms; id=a429b; ts 1722429000123' >&2\nexit 1`)
    const erro = await erroDe(nova('claude', comando).gerar(chamada('oi')))
    expect(erro).not.toBeInstanceOf(CliCallError)
    expect(erro.message).toContain('1429 itens')
  })

  it('o campo estruturado decide: api_error_status 429 sem nenhuma palavra de cota no texto', async () => {
    const comando = await script(`echo '{"is_error":true,"api_error_status":429,"result":"falhou"}'\nexit 1`)
    const erro = await erroDe(nova('claude', comando).gerar(chamada('oi')))
    expect((erro as CliCallError).statusCode).toBe(429)
  })

  it('sucesso com envelope de erro e 429 só dentro do texto de um campo livre: erro comum, e a conta não é marcada', async () => {
    const comando = await script(`echo '{"is_error":true,"result":"o pedido 429 do id 429 falhou; credential cache"}'`)
    const erro = await erroDe(nova('claude', comando).gerar(chamada('oi')))
    expect(erro).not.toBeInstanceOf(CliCallError)
    expect(await marcaDe('claude')).toBeUndefined()
  })
})

describe('auditoria cega 3, D2: billing_error e texto com is_error e saída 0', () => {
  const claude = (comando: string) => createCliModel({ cli: 'claude', command: comando, args: [], modelId: 'claude/teste' })

  it.each([
    ['saída 1', `echo '{"is_error":true,"error":"billing_error","result":"x"}'\nexit 1`],
    ['saída 0', `echo '{"is_error":true,"error":"billing_error","result":"x"}'`],
  ])('billing_error (%s) é erro de conta, marcado no banco com o status 401', async (_nome, corpo) => {
    const erro = await erroDe(claude(await script(`cat >/dev/null\n${corpo}`)).gerar(chamada('oi')))
    expect(erro).toBeInstanceOf(CliCallError)
    expect((erro as CliCallError).statusCode).toBe(401)
    expect(await marcaDe('claude')).toMatchObject({ cli: 'claude', statusCode: 401 })
  })

  it('is_error com saída 0 e conta só no texto (sem campo): erro de conta, marcado', async () => {
    const comando = await script(`cat >/dev/null\necho '{"is_error":true,"result":"Not logged in · Please run /login"}'`)
    const erro = await erroDe(claude(comando).gerar(chamada('oi')))
    expect((erro as CliCallError).statusCode).toBe(401)
    expect(await marcaDe('claude')).toMatchObject({ statusCode: 401 })
  })

  it('is_error com saída 0 e cota só no texto (sem campo): erro de cota, sem marca', async () => {
    const comando = await script(`cat >/dev/null\necho '{"is_error":true,"result":"Claude AI usage limit reached"}'`)
    const erro = await erroDe(claude(comando).gerar(chamada('oi')))
    expect((erro as CliCallError).statusCode).toBe(429)
    expect(await marcaDe('claude')).toBeUndefined()
  })
})

describe('auditoria cega 2, item 5: resposta vazia com sucesso é erro', () => {
  it.each([
    ['claude', `echo '{"is_error":false,"result":""}'`],
    ['claude', `echo '{"is_error":false,"result":"   "}'`],
    ['agy', `echo '{"event":"result","result":{"status":"SUCCESS","response":""}}'`],
  ] as const)('%s devolve texto vazio com código 0: erro, e nenhum texto vazio sai', async (cli, saida) => {
    const comando = await script(`cat >/dev/null\n${saida}`)
    const modelo = createCliModel({ cli, command: comando, args: [], modelId: `${cli}/teste`, encodeInput: cli === 'agy' ? (p) => `${JSON.stringify({ event: 'user', message: { content: p } })}\n` : undefined })
    const erro = await erroDe(modelo.gerar(chamada('oi')))
    expect(erro.message).toMatch(/vazia/)
  })
})

describe('recusa explícita do provedor', () => {
  it.each([
    ['claude', `echo '{"is_error":false,"stop_reason":"refusal","result":"I cannot comply with this request."}'`],
    ['agy', `echo '{"event":"result","result":{"status":"SUCCESS","response":"Sorry, but I cannot comply with this request."}}'`],
  ] as const)('%s vira erro próprio não repetível', async (cli, saida) => {
    const comando = await script(`cat >/dev/null\n${saida}`)
    const modelo = createCliModel({
      cli,
      command: comando,
      args: [],
      modelId: `${cli}/teste`,
      encodeInput: cli === 'agy' ? (p) => `${JSON.stringify({ event: 'user', message: { content: p } })}\n` : undefined,
    })
    const erro = await erroDe(modelo.gerar(chamada('oi')))
    expect(erro).toMatchObject({ code: 'PRODUCAO_TEXT_PROVIDER_REFUSAL', isRetryable: false })
    expect(erro).toBeInstanceOf(Error)
  })
  it.each([
    ['subtype', `{"is_error":false,"subtype":"refusal","result":"resposta bloqueada"}`],
    ['safety_stops', `{"is_error":false,"safety_stops":1,"result":"resposta bloqueada"}`],
  ] as const)('claude: sinal %s também é recusa', async (_campo, json) => {
    const comando = await script(`cat >/dev/null\necho '${json}'`)
    const modelo = createCliModel({ cli: 'claude', command: comando, args: [], modelId: 'claude/teste' })
    await expect(modelo.gerar(chamada('oi'))).rejects.toMatchObject({ code: 'PRODUCAO_TEXT_PROVIDER_REFUSAL' })
  })


  it('não grava recibo quando a CLI recusa', async () => {
    const comando = await script(`cat >/dev/null\necho '{"is_error":false,"stop_reason":"refusal","result":"I cannot comply with this request."}'`)
    const modelo = createCliModel({ cli: 'claude', command: comando, args: [], modelId: 'claude/teste' })
    const pedido = { run: 'run-recusa', step: 'escrever', efeito: 'escrever', rodada: 0, papel: 'escritor', prompt: 'oi' } as const
    await expect(
      pagarUmaVez(pedido, async () => {
        const resposta = await modelo.gerar(chamada('oi'))
        return { texto: resposta.texto }
      }),
    ).rejects.toMatchObject({ code: 'PRODUCAO_TEXT_PROVIDER_REFUSAL' })
    expect(await procurarRecibo(pedido)).toBeUndefined()
  })
})

describe('recusa textual sem falso positivo', () => {
  const prosa = 'Remi fechou a porta. — Desculpe, mas não posso. A cena continuou. “I’m sorry, but I can’t do that.” Então ele saiu.'
  const jsonLine = (valor: unknown) => `printf '%s\\n' ${JSON.stringify(JSON.stringify(valor))}`

  it.each([
    ['claude', `${jsonLine({ is_error: false, result: prosa })}`],
    ['agy', `${jsonLine({ event: 'result', result: { status: 'SUCCESS', response: prosa } })}`],
  ] as const)('%s: diálogo de recusa no meio da prosa não é recusa', async (cli, saida) => {
    const comando = await script(`cat >/dev/null\n${saida}`)
    const modelo = createCliModel({
      cli,
      command: comando,
      args: [],
      modelId: `${cli}/teste`,
      encodeInput: cli === 'agy' ? (p) => `${JSON.stringify({ event: 'user', message: { content: p } })}\n` : undefined,
    })
    const resposta = await modelo.gerar(chamada('oi'))
    expect(resposta.texto).toBe(prosa)
  })

  it('menção a against the policy no meio da prosa não é recusa', async () => {
    const texto = 'The report says the proposal is against the policy, but the story continues after the meeting.'
    const comando = await script(`cat >/dev/null\n${jsonLine({ is_error: false, result: texto })}`)
    const modelo = createCliModel({ cli: 'claude', command: comando, args: [], modelId: 'claude/teste' })
    const resposta = await modelo.gerar(chamada('oi'))
    expect(resposta.texto).toBe(texto)
  })

  it('sinais estruturados continuam sendo recusa em resposta longa', async () => {
    const comando = await script(`cat >/dev/null\n${jsonLine({ is_error: false, stop_reason: 'refusal', result: 'x'.repeat(700) })}`)
    const modelo = createCliModel({ cli: 'claude', command: comando, args: [], modelId: 'claude/teste' })
    await expect(modelo.gerar(chamada('oi'))).rejects.toMatchObject({ code: 'PRODUCAO_TEXT_PROVIDER_REFUSAL' })
  })

  it('status REFUSAL estruturado do agy continua sendo recusa', async () => {
    const comando = await script(`cat >/dev/null\n${jsonLine({ event: 'result', result: { status: 'REFUSAL', response: 'x'.repeat(700) } })}`)
    const modelo = createCliModel({
      cli: 'agy',
      command: comando,
      args: [],
      modelId: 'agy/teste',
      encodeInput: (p) => `${JSON.stringify({ event: 'user', message: { content: p } })}\n`,
    })
    await expect(modelo.gerar(chamada('oi'))).rejects.toMatchObject({ code: 'PRODUCAO_TEXT_PROVIDER_REFUSAL' })
  })
})

describe('chaves de API não chegam às CLIs de assinatura', () => {
  const todas = ['ANTHROPIC_API_KEY', 'GEMINI_API_KEY', 'GOOGLE_API_KEY', 'GOOGLE_GENAI_API_KEY', 'GOOGLE_GENERATIVE_AI_API_KEY', 'OPENAI_API_KEY']
  const guardado: Record<string, string | undefined> = {}
  beforeEach(() => {
    for (const nome of todas) {
      guardado[nome] = process.env[nome]
      process.env[nome] = 'chave-falsa'
    }
  })
  afterEach(() => {
    for (const nome of todas) {
      if (guardado[nome] === undefined) delete process.env[nome]
      else process.env[nome] = guardado[nome]
    }
  })

  it.each([
    ['claude', ['ANTHROPIC_API_KEY']],
    ['agy', ['GEMINI_API_KEY', 'GOOGLE_API_KEY', 'GOOGLE_GENAI_API_KEY', 'GOOGLE_GENERATIVE_AI_API_KEY']],
  ] as const)('%s não recebe %j, e recebe as chaves das outras (só as suas saem)', async (cli, retiradas) => {
    // A CLI falsa devolve as variáveis que recebeu, no formato de saída da própria CLI.
    const lista = todas.map((n) => `${n}=\${${n}-AUSENTE}`).join(',')
    const texto = `\\"${lista}\\"`
    const saida =
      cli === 'claude'
        ? `echo "{\\"is_error\\":false,\\"result\\":${texto}}"`
        : `echo "{\\"event\\":\\"result\\",\\"result\\":{\\"status\\":\\"SUCCESS\\",\\"response\\":${texto}}}"`
    const comando = await script(`cat >/dev/null\n${saida}`)
    const modelo = createCliModel({ cli, command: comando, args: [], modelId: `${cli}/teste`, encodeInput: cli === 'agy' ? (p) => `${JSON.stringify({ event: 'user', message: { content: p } })}\n` : undefined })
    const resposta = await modelo.gerar(chamada('oi'))
    const recebido = Object.fromEntries(resposta.texto.split(',').map((par) => par.split('=') as [string, string]))
    for (const nome of retiradas) expect(recebido[nome]).toBe('AUSENTE')
    for (const nome of todas.filter((n) => !retiradas.includes(n as never))) expect(recebido[nome]).toBe('chave-falsa')
    expect([...CHAVES_DE_API_RETIRADAS[cli]]).toEqual([...retiradas])
  })
})

describe('CLI que sai com um processo neto segurando o stdout', () => {
  it('a chamada termina depois do prazo, com a saída da CLI, em vez de ficar presa', async () => {
    process.env.PLOT_PRAZO_SAIDA_DEPOIS_DO_EXIT_MS = '500'
    try {
      const comando = await script(`sleep 30 &\necho 'falha com neto vivo' >&2\nexit 1`)
      const modelo = createCliModel({ cli: 'claude', command: comando, args: [], modelId: 'claude/teste' })
      const inicio = Date.now()
      const erro = await erroDe(modelo.gerar(chamada('oi')))
      expect(erro.message).toContain('falha com neto vivo')
      expect(Date.now() - inicio).toBeLessThan(10_000)
    } finally {
      delete process.env.PLOT_PRAZO_SAIDA_DEPOIS_DO_EXIT_MS
    }
  }, 15_000)
})
