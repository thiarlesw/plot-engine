import { chmod, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { CLI_TIMEOUT_PADRAO_MS, CLI_TIMEOUT_REVISAO_DE_ATO_MS, gerarTextoDoPapel, PAPEIS } from '../src/livro/chamada'
import { ajustesDoAgy, criarModeloDoAgy } from '../src/models/agy'
import { claudeOpusMedioModel } from '../src/models/claude'
import { argumentosSessaoClaude, CliCallError, createCliModel, erroDeSessaoAusente } from '../src/models/cli-model'
import { pastaTemp } from './helpers/tmp'

const realPath = process.env.PATH ?? ''
const agyModel = criarModeloDoAgy({ exigirCwd: false })

let fakeRoot = ''
let fakeBin = ''
let behaviorFile = ''
let callLog = ''

const fakeCli = `import { appendFileSync, readFileSync } from 'node:fs'
import { basename } from 'node:path'

const cli = basename(process.argv[1])
const args = process.argv.slice(2)
const behaviorPath = process.env.FAKE_BEHAVIOR_FILE
const logPath = process.env.FAKE_CALL_LOG
const prompt = readFileSync(0, 'utf8')
const fail = (message) => {
  console.error(message)
  process.exit(91)
}
const has = (...expected) => expected.every((value) => args.includes(value))
const valueAfter = (flag) => {
  const index = args.indexOf(flag)
  return index === -1 ? undefined : args[index + 1]
}

if (cli === 'claude') {
  if (!has('-p', '--output-format', 'json', '--tools', '', '--no-session-persistence', '--safe-mode', '--setting-sources', '--model', 'opus', '--system-prompt')) {
    fail('argv claude inválido')
  }
  if (valueAfter('--setting-sources') !== '') fail('--setting-sources deve ser vazio')
  if (process.env.ANTHROPIC_API_KEY !== undefined) fail('ANTHROPIC_API_KEY não foi removida')
}
if (cli === 'agy') {
  if (!has('--input-format', 'stream-json', '--output-format', 'stream-json', '--sandbox', '--settings', '--add-dir', '--model', 'gemini-4-neon-high')) fail('argv agy inválido')
  if (args.includes('--mode')) fail('agy não deve receber --mode')
  if (args.includes('--dangerously-skip-permissions')) fail('agy não deve aprovar ferramentas')
  let settings
  try {
    settings = JSON.parse(valueAfter('--settings'))
  } catch {
    fail('--settings do agy não é JSON')
  }
  if (settings.toolPermission === 'strict') fail('toolPermission strict bloquearia até a leitura')
  const deny = settings.permissions?.deny ?? []
  for (const rule of ['write_file(*)', 'read_url(*)', 'execute_url(*)', 'command(*)', 'mcp(*)']) {
    if (!deny.includes(rule)) fail('deny do agy sem ' + rule)
  }
  if (!(settings.permissions?.allow ?? []).includes('read_file(' + process.cwd() + ')')) fail('agy sem allow de leitura da pasta de trabalho')
  if (valueAfter('--add-dir') !== process.cwd()) fail('--add-dir não é a pasta de trabalho')
  const lines = prompt.trim().split(String.fromCharCode(10))
  if (lines.length !== 1) fail('entrada agy não é uma linha')
  const input = JSON.parse(lines[0])
  if (input.event !== 'user' || typeof input.message?.content !== 'string') fail('envelope agy inválido')
}

const log = readFileSync(logPath, 'utf8')
const calls = JSON.parse(readFileSync(behaviorPath, 'utf8'))
const index = log.split(String.fromCharCode(10)).filter((line) => {
  try {
    return JSON.parse(line).event === 'start' && JSON.parse(line).cli === cli
  } catch {
    return false
  }
}).length
const behavior = calls[cli]?.[index] ?? { kind: 'success', text: 'resposta padrão' }
appendFileSync(logPath, JSON.stringify({
  event: 'start',
  cli,
  args,
  prompt,
  system: valueAfter('--system-prompt'),
  cwd: process.cwd(),
  pid: process.pid,
}) + String.fromCharCode(10))
if (behavior.kind === 'hang') Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 60_000)
Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, Number(process.env.FAKE_DELAY_MS ?? 0))

if (behavior.kind === 'success') {
  if (cli === 'claude') console.log(JSON.stringify({ is_error: false, result: behavior.text }))
  if (cli === 'agy') console.log(JSON.stringify({ event: 'result', result: { status: 'SUCCESS', response: behavior.text } }))
} else if (behavior.kind === 'quota') {
  if (cli === 'claude') console.log(JSON.stringify({ is_error: true, error: 'rate_limit', result: '429 quota exceeded' }))
  if (cli === 'agy') {
    console.log('error: Individual quota reached')
    console.log('AGY_ERROR: ' + JSON.stringify({ status: 'RESOURCE_EXHAUSTED', error_code: 429, retryable: true }))
    console.log(JSON.stringify({ event: 'result', result: { status: 'ERROR', response: '', error: 'Individual quota reached' } }))
    process.exitCode = 3
  }
} else if (behavior.kind === 'account') {
  if (cli === 'claude') console.log(JSON.stringify({ is_error: true, error: 'account_on_hold', result: 'account_on_hold' }))
  if (cli === 'agy') {
    console.log(JSON.stringify({ event: 'result', result: { status: 'ERROR', error: 'authentication_failed' } }))
    process.exitCode = 3
  }
} else if (behavior.kind === 'truncated') {
  if (cli === 'claude') process.stdout.write('{"result":"sem fechamento"')
  if (cli === 'agy') console.log(JSON.stringify({ event: 'message', message: 'parcial' }))
}
appendFileSync(logPath, JSON.stringify({ event: 'end', cli }) + String.fromCharCode(10))
`

async function installFakeClis(
  behaviors:
    | Array<{ kind: string; text?: string }>
    | Record<string, Array<{ kind: string; text?: string }>>,
  delay = 0,
) {
  if (fakeRoot) await rm(fakeRoot, { recursive: true, force: true })
  fakeRoot = await pastaTemp('models')
  fakeBin = join(fakeRoot, 'bin')
  await mkdir(fakeBin)
  behaviorFile = join(fakeRoot, 'behaviors.json')
  callLog = join(fakeRoot, 'calls.log')
  const configured = Array.isArray(behaviors) ? { claude: behaviors, agy: behaviors } : behaviors
  await writeFile(behaviorFile, JSON.stringify(configured))
  await writeFile(callLog, '')
  for (const cli of ['claude', 'agy']) {
    const path = join(fakeBin, cli)
    await writeFile(path, ['#!/usr/bin/env node', fakeCli].join(String.fromCharCode(10)))
    await chmod(path, 0o755)
  }
  process.env.FAKE_BEHAVIOR_FILE = behaviorFile
  process.env.FAKE_CALL_LOG = callLog
  process.env.FAKE_DELAY_MS = String(delay)
  process.env.PATH = `${fakeBin}:${realPath}`
}

async function gerar(modelo: typeof claudeOpusMedioModel, prompt = 'teste', abortSignal?: AbortSignal) {
  return modelo.gerar({
    systemPrompt: 'Responda ao prompt do usuário sem usar ferramentas.',
    prompt,
    abortSignal,
  })
}

function textoDe(resultado: Awaited<ReturnType<typeof gerar>>): string {
  return resultado.texto
}

async function callRecords() {
  return (await readFile(callLog, 'utf8'))
    .split('\n')
    .filter(Boolean)
    .map((line) => JSON.parse(line) as { event: string; cli: string; prompt?: string; system?: string; args?: string[]; cwd?: string; pid?: number })
}

beforeEach(async () => {
  process.env.PLOT_DADOS_DIR = await pastaTemp('models-dados')
  await installFakeClis([{ kind: 'success', text: 'ok' }])
})

afterEach(async () => {
  delete process.env.PLOT_DADOS_DIR
  process.env.PATH = realPath
  delete process.env.FAKE_BEHAVIOR_FILE
  delete process.env.FAKE_CALL_LOG
  delete process.env.FAKE_DELAY_MS
  if (fakeRoot) await rm(fakeRoot, { recursive: true, force: true })
  fakeRoot = ''
})

describe('modelos de CLI', () => {
  it.each([
    ['claude', claudeOpusMedioModel, 'claude/opus-medium'],
    ['agy', agyModel, 'agy/gemini-4-neon-high'],
  ] as const)('responde pela %s', async (nome, model, modelId) => {
    const result = await gerar(model)
    expect(textoDe(result)).toBe('ok')
    expect(model.provider).toBe(`plot/${nome}`)
    expect(model.modelId).toBe(modelId)
    expect(result.modelId).toBe(modelId)
  })

  it('leva as permissões do agy (só leitura da pasta de trabalho) só por --settings da sessão', async () => {
    await gerar(agyModel)
    const record = (await callRecords()).find((item) => item.event === 'start' && item.cli === 'agy')
    const args = record?.args ?? []
    expect(args).toContain('--sandbox')
    expect(args).not.toContain('--mode')
    const pasta = args[args.indexOf('--add-dir') + 1] ?? ''
    expect(pasta).toMatch(/plot-motor-agy-/)
    expect(JSON.parse(args[args.indexOf('--settings') + 1] ?? 'null')).toEqual(ajustesDoAgy(pasta))
  })

  it('o modelo do segundo leitor de ato não roda sem a pasta do livro', async () => {
    const { agySegundoLeitorModel } = await import('../src/models/agy')
    await expect(agySegundoLeitorModel.gerar({ prompt: 'x' })).rejects.toThrow(/pasta do livro/)
  })

  it('a CLI falsa do agy recusa chamada sem a trava', async () => {
    const semTrava = createCliModel({
      cli: 'agy',
      command: 'agy',
      args: ['--input-format', 'stream-json', '--output-format', 'stream-json', '--sandbox'],
      modelId: 'agy/default',
      encodeInput: (prompt) => `${JSON.stringify({ event: 'user', message: { content: prompt } })}\n`,
    })
    await expect(semTrava.gerar({ prompt: 'x' })).rejects.toThrow(/argv agy inválido/)
  })

  it.each([
    ['claude', claudeOpusMedioModel, 429, /quota/i],
    ['agy', agyModel, 429, /quota|resource exhausted/i],
    ['claude', claudeOpusMedioModel, 403, /account_on_hold/i],
    ['agy', agyModel, 401, /authentication_failed/i],
  ] as const)('%s devolve CliCallError não repetível em cota/conta', async (cli, model, statusCode, regex) => {
    await installFakeClis({
      [cli]: [{ kind: statusCode === 429 ? 'quota' : 'account' }],
    })
    const erro = await gerar(model).catch((e: unknown) => e)
    expect(erro).toBeInstanceOf(CliCallError)
    expect((erro as CliCallError).statusCode).toBe(statusCode)
    expect((erro as CliCallError).isRetryable).toBe(false)
    expect((erro as Error).message).toMatch(regex)
    const starts = (await callRecords()).filter((record) => record.event === 'start')
    expect(starts.map((record) => record.cli)).toEqual([cli])
  })

  it.each([
    ['claude', claudeOpusMedioModel],
    ['agy', agyModel],
  ] as const)('rejeita saída truncada pela %s', async (_nome, model) => {
    await installFakeClis({ claude: [{ kind: 'truncated' }], agy: [{ kind: 'truncated' }] })
    await expect(gerar(model)).rejects.toThrow(/truncada|fechamento|agent_end|result ausente/i)
  })

  it('passa sistema separado para o claude com --setting-sources vazio e cwd fora de git', async () => {
    await claudeOpusMedioModel.gerar({
      systemPrompt: 'regra privada',
      prompt: 'pergunta',
    })
    const record = (await callRecords()).find((item) => item.event === 'start')
    expect(record?.system).toBe('regra privada')
    expect(record?.prompt).toContain('pergunta')
    expect(record?.prompt).not.toContain('regra privada')
    expect(record?.args).toContain('--setting-sources')
    expect(record?.args?.[record.args.indexOf('--setting-sources') + 1]).toBe('')
    expect(record?.cwd).toMatch(/plot-claude-/)
  })

  it('argumentosSessaoClaude alterna stateless, --session-id e --resume (com --fork-session) omitindo --no-session-persistence e --system-prompt', () => {
    const base = ['-p', '--model', 'opus', '--output-format', 'json', '--no-session-persistence']
    expect(argumentosSessaoClaude(base, 'SYS')).toEqual([...base, '--system-prompt', 'SYS'])
    expect(argumentosSessaoClaude(base, 'SYS', { sessionId: 'sess-1' })).toEqual([
      '-p',
      '--model',
      'opus',
      '--output-format',
      'json',
      '--session-id',
      'sess-1',
      '--system-prompt',
      'SYS',
    ])
    expect(argumentosSessaoClaude(base, 'SYS', { resumeSessionId: 'sess-1' })).toEqual([
      '-p',
      '--model',
      'opus',
      '--output-format',
      'json',
      '--resume',
      'sess-1',
    ])
    expect(argumentosSessaoClaude(base, 'SYS', { resumeSessionId: 'sess-1', forkSession: true, sessionId: 'sess-2' })).toEqual([
      '-p',
      '--model',
      'opus',
      '--output-format',
      'json',
      '--resume',
      'sess-1',
      '--fork-session',
      '--session-id',
      'sess-2',
    ])
    expect(erroDeSessaoAusente(new Error('No conversation found with session ID abc'))).toBe(true)
    expect(erroDeSessaoAusente(new Error('timeout genérico'))).toBe(false)
  })

  it('entrega prompt de 2 MB pela entrada padrão', async () => {
    const prompt = 'x'.repeat(2 * 1024 * 1024)
    await gerar(claudeOpusMedioModel, prompt)
    const record = (await callRecords()).find((item) => item.event === 'start')
    expect(Buffer.byteLength(record?.prompt ?? '')).toBeGreaterThanOrEqual(2 * 1024 * 1024)
  })

  it('serializa duas chamadas simultâneas no processo', async () => {
    await installFakeClis({
      claude: [
        { kind: 'success', text: 'um' },
        { kind: 'success', text: 'dois' },
      ],
      agy: [{ kind: 'success' }],
    }, 40)
    const results = await Promise.all([gerar(claudeOpusMedioModel, 'um'), gerar(claudeOpusMedioModel, 'dois')])
    expect(results.map(textoDe)).toEqual(['um', 'dois'])
    const lifecycle = (await callRecords()).filter((record) => record.cli === 'claude').map((record) => record.event)
    expect(lifecycle).toEqual(['start', 'end', 'start', 'end'])
  })

  it('não abre processo para uma chamada cancelada na fila', async () => {
    await installFakeClis({
      claude: [{ kind: 'success', text: 'primeira' }],
      agy: [{ kind: 'success' }],
    }, 80)
    const primeiro = gerarTextoDoPapel('escritor', 'primeira')
    const controller = new AbortController()
    const segundo = gerarTextoDoPapel('escritor', 'cancelada', { abortSignal: controller.signal })
    setTimeout(() => controller.abort(new Error('cancelado na fila')), 5)
    await expect(segundo).rejects.toThrow(/cancelado na fila/)
    await primeiro
    expect((await callRecords()).filter((record) => record.event === 'start')).toHaveLength(1)
  })

  it('usa 20 minutos como limite padrão e 45 minutos no revisor de ato', () => {
    expect(CLI_TIMEOUT_PADRAO_MS).toBe(20 * 60 * 1000)
    expect(CLI_TIMEOUT_REVISAO_DE_ATO_MS).toBe(45 * 60 * 1000)
    for (const [nome, desc] of Object.entries(PAPEIS)) {
      expect(desc.timeoutMs).toBe(nome === 'revisor-de-ato' || nome === 'segundo-leitor-de-ato' ? CLI_TIMEOUT_REVISAO_DE_ATO_MS : CLI_TIMEOUT_PADRAO_MS)
    }
  })

  it('encerra o processo da CLI quando o AbortSignal dispara', async () => {
    await installFakeClis({ claude: [{ kind: 'hang' }] })
    const controller = new AbortController()
    const chamada = gerar(claudeOpusMedioModel, 'teste', controller.signal)
    const inicio = Date.now()
    let starts: Awaited<ReturnType<typeof callRecords>> = []
    while (Date.now() - inicio < 3_000) {
      starts = (await callRecords()).filter((record) => record.event === 'start')
      if (starts.length >= 1) break
      await new Promise((r) => setTimeout(r, 20))
    }
    expect(starts).toHaveLength(1)
    controller.abort(new Error('abortado no teste'))
    await expect(chamada).rejects.toThrow()
    const records = await callRecords()
    expect(records.some((record) => record.event === 'end' && record.cli === 'claude')).toBe(false)
    const pid = starts[0]?.pid
    expect(pid).toBeTypeOf('number')
    expect(() => process.kill(pid!, 0)).toThrow()
  }, 15_000)

  it('mata processos-netos órfãos que herdam stdout ao abortar, em menos de KILL_GRACE_MS + 2 s', async () => {
    const pidFile = join(fakeRoot, 'neto.pid')
    const claudeScript = join(fakeBin, 'claude')
    await writeFile(
      claudeScript,
      `#!/bin/sh\nsleep 30 &\necho $! > '${pidFile}'\nwait\n`,
    )
    await chmod(claudeScript, 0o755)

    const inicio = Date.now()
    let erro: unknown
    try {
      await gerar(claudeOpusMedioModel, 'teste', AbortSignal.timeout(250))
    } catch (e) {
      erro = e
    }
    const duracaoMs = Date.now() - inicio
    const netoPid = Number((await readFile(pidFile, 'utf8')).trim())
    expect(netoPid).toBeGreaterThan(0)
    try {
      expect(erro).toBeDefined()
      expect(duracaoMs).toBeLessThan(7_000)
      expect(() => process.kill(netoPid, 0)).toThrow()
    } finally {
      try {
        process.kill(netoPid, 'SIGKILL')
      } catch {}
    }
  }, 40_000)
})
