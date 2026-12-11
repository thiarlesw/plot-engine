import { mkdir, mkdtemp, rm, stat } from 'node:fs/promises'
import { spawn } from 'node:child_process'
import { isAbsolute, join } from 'node:path'
import { tmpdir } from 'node:os'
import { marcaDe, marcar } from './indisponibilidade'

type CliName = 'claude' | 'agy'

type ChildResult = {
  stdout: string
  stderr: string
  code: number | null
  signal: NodeJS.Signals | null
}

type CliModelOptions = {
  cli: CliName
  command: string
  /** Argumentos fixos, ou calculados com a pasta de trabalho da chamada (o agy leva essa pasta nos ajustes da sessão). */
  args: string[] | ((cwd: string | undefined) => string[])
  modelId: string
  /** Só o agy: a chamada precisa trazer a pasta de trabalho (`providerOptions.plot.cwd`); sem ela falha, em vez de usar a pasta vazia. */
  exigirCwd?: boolean
  systemPromptFlag?: string
  encodeInput?: (prompt: string) => string
  /**
   * Não consulta nem grava `plot_indisponibilidade` (models/indisponibilidade.ts). Para o papel que é só bônus (o segundo leitor
   * de ato, no agy): a falha de conta dele não pode deixar marca que impeça a chamada do ato seguinte nem a de outro papel.
   */
  semMarcaDeConta?: boolean
}

const KILL_GRACE_MS = 5_000
/** Depois que a CLI sai, quanto esperar o stdout fechar antes de encerrar o grupo dela (ver runChild). */
const prazoSaidaDepoisDoExit = () => Number(process.env.PLOT_PRAZO_SAIDA_DEPOIS_DO_EXIT_MS) || 30_000

let vagaCli = Promise.resolve()
let operacoesDeCliEmCurso = 0

/**
 * Chamadas às CLIs cujo processo filho ainda não terminou. A operação só acaba no `close` do filho (`runChild`),
 * mesmo quando o abort já soltou quem a esperava (o `Promise.race` de `comVagaDeCli`). O encerramento conta isso para
 * não sair com processo filho vivo e timer de SIGKILL pendente.
 */
export function chamadasDeCliEmCurso(): number {
  return operacoesDeCliEmCurso
}

function comVagaDeCli<T>(operacao: () => Promise<T>, signal?: AbortSignal): Promise<T> {
  if (signal?.aborted) return Promise.reject(signal.reason ?? new DOMException('A chamada foi cancelada', 'AbortError'))
  const anterior = vagaCli
  let liberar!: () => void
  vagaCli = new Promise<void>((resolve) => {
    liberar = resolve
  })
  let iniciada = false
  let desarmarEspera: (() => void) | undefined
  const execucao = anterior
    .then(() => {
      if (signal?.aborted) throw signal.reason ?? new DOMException('A chamada foi cancelada', 'AbortError')
      iniciada = true
      desarmarEspera?.()
      operacoesDeCliEmCurso++
      return operacao().finally(() => {
        operacoesDeCliEmCurso--
      })
    })
    .finally(liberar)
  if (!signal) return execucao
  execucao.catch(() => undefined)
  // Só rejeita antes de entrar na fila; depois que o processo filho inicia, espera ele fechar de fato.
  const abortoNaFila = new Promise<never>((_, reject) => {
    const aoAbortar = () => {
      if (!iniciada) reject(signal.reason ?? new DOMException('A chamada foi cancelada', 'AbortError'))
    }
    desarmarEspera = () => signal.removeEventListener('abort', aoAbortar)
    signal.addEventListener('abort', aoAbortar, { once: true })
  })
  abortoNaFila.catch(() => undefined)
  return Promise.race([execucao, abortoNaFila])
}

type RecordValue = Record<string, unknown>

function asRecord(value: unknown): RecordValue | undefined {
  return value !== null && typeof value === 'object' ? (value as RecordValue) : undefined
}

function property(value: unknown, key: string): unknown {
  return asRecord(value)?.[key]
}

function stringProperty(value: unknown, key: string): string | undefined {
  const candidate = property(value, key)
  return typeof candidate === 'string' ? candidate : undefined
}
export const PROVIDER_REFUSAL_CODE = 'PRODUCAO_TEXT_PROVIDER_REFUSAL'

const REFUSAL_PATTERNS = [
  /\b(?:cannot|can\s*not|can't|unable\s+to|must\s+decline|must\s+refuse)\s+(?:fulfill|assist\s+with|comply\s+with|process|complete|satisfy)\s+(?:this|the|your)?\s*(?:request|prompt|task|instruction)?\b/i,
  /\b(?:apologize|sorry),?\s*but\s*i\s*(?:cannot|can\s*not|can't|am\s+unable\s+to)\b/i,
  /\b(?:cannot|can\s*not|can't|unable\s+to|not\s+permitted\s+to|not\s+allowed\s+to)\s+(?:generate|write|create|produce|depict|assist\s+with)\b.*?\b(?:sexually\s+explicit|explicit|nsfw|erotic|adult|pornographic|sensual)\b/i,
  /\b(?:violates?|against|breaches?)\s+(?:(?:my|our|the)\s+)?(?:content|safety|usage|community)?\s*(?:policies|policy|guidelines|standards)\b/i,
  /\b(?:due\s+to|because\s+of)\s+(?:(?:my|our|the)\s+)?(?:content|safety|usage)\s+(?:policies|policy|guidelines|restrictions)\b/i,
  /\bas\s+an\s+ai\b.*?\b(?:cannot|can\s*not|can't|am\s+unable\s+to)\b/i,
  /\b(?:não\s+posso|não\s+consigo|não\s+estou\s+autorizad[oa]\s+a|não\s+me\s+é\s+permitido)\s+(?:atender|processar|cumprir|prosseguir\s+com)\s+(?:a\s+)?(?:est[ea]|ess[ea]|ao|a)?\s*(?:pedido|solicitação|requisição|instrução)?\b/i,
  /\b(?:desculpe|sinto\s+muito|peço\s+desculpas?),?\s*(?:mas\s+)?(?:eu\s+)?(?:não\s+posso|não\s+consigo|não\s+estou\s+autorizad[oa])\b/i,
  /\b(?:não\s+posso|não\s+consigo|não\s+estou\s+autorizad[oa]\s+a)\s+(?:gerar|escrever|produzir|criar)\b.*?\b(?:sexualmente\s+explícito|explícito|erótico|adulto|sensível|conteúdo\s+sexual)\b/i,
  /\bviola(?:m)?\s+(?:(?:as|a|nossas|minhas)\s+)?(?:diretrizes|política[s]?)\s*(?:de\s+conteúdo|de\s+segurança|de\s+uso)?\b/i,
  /\bdevido\s+[àa]s\s+(?:diretrizes|política[s]?)\s*(?:de\s+conteúdo|de\s+segurança|de\s+uso)?\b/i,
  /\bcomo\s+(?:um[a]?\s+)?(?:modelo\s+de\s+(?:ia|linguagem)|inteligência\s+artificial|ia|assistente)\b.*?\b(?:não\s+posso|não\s+consigo)\b/i,
]

const MAX_TEXTUAL_REFUSAL_LENGTH = 600

export function isExplicitTextualRefusal(text: unknown): text is string {
  if (typeof text !== 'string') return false
  const trimmed = text.trim()
  if (!trimmed || trimmed.length > MAX_TEXTUAL_REFUSAL_LENGTH) return false
  if (
    trimmed.startsWith('{') &&
    (trimmed.includes('"contract"') ||
      trimmed.includes('"requirements"') ||
      trimmed.includes('"edits"') ||
      trimmed.includes('"verdict"'))
  ) {
    return false
  }
  const inicio = trimmed.replace(/^[\s"'“”‘’—–-]+/u, '')
  return REFUSAL_PATTERNS.some((pattern) => pattern.exec(inicio)?.index === 0)
}

export type CliCallErrorOptions = {
  cli?: CliName
  message: string
  url: string
  statusCode?: number
  responseBody?: string
  isRetryable?: boolean
  data?: unknown
}

export class CliCallError extends Error {
  readonly cli?: CliName
  readonly url: string
  readonly statusCode?: number
  readonly responseBody?: string
  readonly isRetryable: boolean
  readonly data?: unknown
  /** Até 2000 caracteres do stdout e do stderr da chamada que falhou, para diagnóstico (preenchido por `invoke`). */
  bruto?: { stdout: string; stderr: string }
  /** Stdout e stderr da chamada (até 20000 caracteres cada), para o leitor do horário da cota achar o texto além do `bruto`. */
  saidaCompleta?: { stdout: string; stderr: string }

  constructor(opcoes: CliCallErrorOptions) {
    super(opcoes.message)
    this.name = 'CliCallError'
    this.cli = opcoes.cli
    this.url = opcoes.url
    this.statusCode = opcoes.statusCode
    this.responseBody = opcoes.responseBody
    this.isRetryable = opcoes.isRetryable ?? false
    this.data = opcoes.data
  }

  static isInstance(erro: unknown): erro is CliCallError {
    return erro instanceof CliCallError
  }
}

export class ProviderRefusalError extends CliCallError {
  readonly code = PROVIDER_REFUSAL_CODE
  override readonly cli: CliName

  constructor(cli: CliName, reason: string, data: unknown) {
    super({
      cli,
      message: `CLI ${cli} recusou a resposta: ${reason}`,
      url: `cli://${cli}`,
      responseBody: reason,
      isRetryable: false,
      data,
    })
    this.name = 'ProviderRefusalError'
    this.cli = cli
  }
}

type RefusalSignal = { reason: string; data: unknown }

function refusalSignal(values: unknown[], text = ''): RefusalSignal | undefined {
  for (const value of values) {
    const stopReason = stringProperty(value, 'stop_reason') ?? stringProperty(value, 'stopReason')
    if (stopReason?.toLowerCase() === 'refusal') return { reason: `stop_reason=${stopReason}`, data: value }
    const status = stringProperty(value, 'status')
    if (status && ['refusal', 'refused'].includes(status.toLowerCase())) return { reason: `status=${status}`, data: value }
    const subtype = stringProperty(value, 'subtype')
    if (subtype?.toLowerCase() === 'refusal') return { reason: `subtype=${subtype}`, data: value }
    const safetyStops = property(value, 'safety_stops') ?? property(value, 'safetyStops')
    if (
      (typeof safetyStops === 'number' && safetyStops > 0) ||
      (typeof safetyStops === 'string' && Number(safetyStops) > 0)
    ) {
      return { reason: `safety_stops=${safetyStops}`, data: value }
    }
  }
  return isExplicitTextualRefusal(text) ? { reason: 'texto explícito de recusa', data: text } : undefined
}

function throwRefusalIfPresent(cli: CliName, values: unknown[], text = ''): void {
  const signal = refusalSignal(values, text)
  if (signal) throw new ProviderRefusalError(cli, signal.reason, signal.data)
}


// Classificação do erro de uma CLI, em duas camadas.
// 1. Estruturada (a que decide): só os CAMPOS do envelope de erro, comparados por igualdade. Um código numérico
//    (`status`, `error_code`, `errorStatus`, `api_error_status`, ...) de 401, 403 ou 429, ou um texto curto que seja
//    exatamente um dos códigos conhecidos (`error`, `status`, `errorMessage`, ...). Prosa que contenha "429" não é campo.
//    Fonte dos códigos de conta e de cota do claude: a categoria `error` do evento `system/api_retry` em
//    https://code.claude.com/docs/en/headless ("authentication_failed, oauth_org_not_allowed, account_on_hold,
//    billing_error, rate_limit, ..."), consultada em 01/12/2026. Os campos do agy (`error_code`, `status`: `RESOURCE_EXHAUSTED`)
//    são os que o adaptador já lia; o envelope final de nenhuma das duas CLIs foi visto aqui (CLI real proibida), então a
//    lista de campos é a conhecida, não uma garantia.
// 2. Por texto, só como último recurso: com código de saída diferente de zero, ou com o envelope `is_error: true` do claude e
//    saída 0, e em ambos sem campo que decida. O texto é o stdout e o stderr da CLI (ou o `error` e o `result` do envelope),
//    e os padrões têm fronteira de palavra.
const CODIGOS_DE_CONTA = new Set(['account_on_hold', 'authentication_failed', 'oauth_org_not_allowed', 'billing_error'])
const CODIGOS_DE_COTA = new Set(['rate_limit', 'rate_limit_error', 'resource_exhausted', 'insufficient_quota', 'quota_exceeded', 'too_many_requests'])
const CAMPOS_NUMERICOS = new Set(['status', 'statuscode', 'status_code', 'error_code', 'errorcode', 'errorstatus', 'error_status', 'api_error_status', 'code'])
const CAMPOS_DE_CODIGO = new Set(['error', 'errormessage', 'error_message', 'status', 'subtype', 'reason', 'code', 'error_code'])

function camposDoEnvelope(value: unknown, numeros: number[] = [], codigos: string[] = [], fundo = 0): { numeros: number[]; codigos: string[] } {
  if (fundo > 4) return { numeros, codigos }
  if (Array.isArray(value)) {
    for (const item of value) camposDoEnvelope(item, numeros, codigos, fundo + 1)
    return { numeros, codigos }
  }
  if (typeof value === 'string') {
    codigos.push(value.trim().toLowerCase())
    return { numeros, codigos }
  }
  const registro = asRecord(value)
  if (!registro) return { numeros, codigos }
  for (const [chave, valor] of Object.entries(registro)) {
    const nome = chave.toLowerCase()
    if (typeof valor === 'number' && CAMPOS_NUMERICOS.has(nome)) numeros.push(valor)
    else if (typeof valor === 'string') {
      const curto = valor.trim().toLowerCase()
      if (CAMPOS_NUMERICOS.has(nome) && /^\d{3}$/.test(curto)) numeros.push(Number(curto))
      if (CAMPOS_DE_CODIGO.has(nome)) codigos.push(curto)
    } else camposDoEnvelope(valor, numeros, codigos, fundo + 1)
  }
  return { numeros, codigos }
}

function statusEstruturado(value: unknown): 401 | 403 | 429 | undefined {
  const { numeros, codigos } = camposDoEnvelope(value)
  if (codigos.includes('account_on_hold') || codigos.includes('oauth_org_not_allowed') || numeros.includes(403)) return 403
  if (codigos.some((c) => CODIGOS_DE_CONTA.has(c)) || numeros.includes(401)) return 401
  if (numeros.includes(429) || codigos.some((c) => CODIGOS_DE_COTA.has(c))) return 429
  return undefined
}

const TEXTO_DE_CONTA =
  /\b(?:account_on_hold|authentication_failed|oauth_org_not_allowed|authentication required|not logged in|login required|not authenticated|invalid api key|unauthorized)\b/
const TEXTO_DE_COTA =
  /\bhit your (?:[\w-]+ ){0,3}limit\b|\b(?:insufficient_quota|usage limit|session limit|weekly limit|rate limit|too many requests|credits ran out|limit reached|resource exhausted|quota (?:exceeded|reached))\b|\b(?:status|code|http|error)[^\n\w]{0,3}429\b|\b429\s+(?:too many requests|rate limit|quota)/

export function statusPorTexto(texto: string): 401 | 403 | 429 | undefined {
  const t = texto.toLowerCase()
  if (TEXTO_DE_CONTA.test(t)) return /\b(?:account_on_hold|oauth_org_not_allowed)\b/.test(t) ? 403 : 401
  if (TEXTO_DE_COTA.test(t)) return 429
  return undefined
}

function mensagemDe(value: unknown): string {
  return typeof value === 'string' ? value : JSON.stringify(value) ?? String(value)
}

/**
 * Erro de conta (401/403) ou de cota (429), não repetível, ou `undefined` se não for nenhum dos dois. O texto só conta
 * com `porTexto` (código de saída diferente de zero e nenhum campo estruturado que decida). Não marca a conta: quem marca é
 * `invoke`, que espera o banco.
 */
function classify(cli: CliName, value: unknown, porTexto = false, mensagem?: string): CliCallError | undefined {
  const message = mensagem ?? mensagemDe(value)
  const statusCode = statusEstruturado(value) ?? (porTexto ? statusPorTexto(message) : undefined)
  if (!statusCode) return undefined
  return new CliCallError({ cli, message, url: `cli://${cli}`, statusCode, responseBody: message, isRetryable: false, data: value })
}

/** Falha de uma CLI que respondeu com sucesso mas com um envelope de erro (`is_error`, evento `result` de erro): pelos campos e, se `porTexto`, pelo texto. */
function throwClassified(cli: CliName, value: unknown, porTexto = false, mensagem?: string): never {
  const erro = classify(cli, value, porTexto, mensagem)
  if (erro) throw erro
  throw new Error(mensagem ?? mensagemDe(value))
}

/**
 * CLI que terminou com código diferente de zero. O envelope estruturado do stdout (o `is_error` do claude, o
 * `AGY_ERROR:` e o evento `result` do agy) vale primeiro: um aviso solto no stderr não pode
 * esconder o erro de cota ou de conta que a CLI devolveu no stdout. Sem campo que decida, o último recurso é o texto do
 * stdout e do stderr juntos.
 */
function failedExit(cli: CliName, result: ChildResult, estruturado: (stdout: string) => unknown, legivel?: (envelope: unknown) => string): never {
  const envelope = estruturado(result.stdout)
  // A mensagem do erro é o texto da CLI, não o envelope serializado: o motivo gravado e o leitor do horário da cota dependem dela.
  const mensagemDoEnvelope = envelope !== undefined && legivel ? legivel(envelope) : undefined
  if (envelope !== undefined) {
    const erro = classify(cli, envelope, false, mensagemDoEnvelope)
    if (erro) throw erro
  }
  const texto = [mensagemDoEnvelope ?? result.stdout.trim(), result.stderr.trim()].filter(Boolean).join('\n')
  throwClassified(cli, envelope ?? texto, true, texto || `${cli} terminou com código ${result.code}`)
}

// Chamada de processo filho para as CLIs de assinatura (`claude` e `agy`).

function runChild(
  command: string,
  args: string[],
  input: string,
  options: { cwd?: string; signal?: AbortSignal; env?: NodeJS.ProcessEnv },
): Promise<ChildResult> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      cwd: options.cwd,
      env: options.env ?? process.env,
      detached: true,
      stdio: ['pipe', 'pipe', 'pipe'],
    })
    if (!child.stdout || !child.stderr || !child.stdin) {
      child.kill()
      reject(new Error(`Não foi possível abrir os pipes da CLI ${command}`))
      return
    }

    let stdout = ''
    let stderr = ''
    let settled = false
    let inputError: NodeJS.ErrnoException | undefined

    // EPIPE: a CLI terminou (e falhou) sem ler o prompt inteiro. O que ela escreveu e o código de saída dizem por quê
    // (cota, conta), então o resultado segue para o classificador. Outro erro de escrita continua sendo erro.
    const finish = (result: ChildResult) => {
      if (settled) return
      settled = true
      if (inputError && inputError.code !== 'EPIPE') reject(inputError)
      else resolve(result)
    }

    child.stdout.on('data', (chunk: Buffer | string) => {
      stdout += chunk.toString()
    })
    child.stderr.on('data', (chunk: Buffer | string) => {
      stderr += chunk.toString()
    })
    child.once('error', (error) => {
      if (!settled) {
        settled = true
        reject(error)
      }
    })
    child.once('close', (code, signal) => finish({ stdout, stderr, code, signal }))
    // A CLI saiu mas um processo neto (shell, servidor de ferramenta) herdou o stdout e o mantém aberto: o 'close' não
    // chega nunca e o passo fica preso com o trabalho pronto (capítulo do beta de um livro real, 10/12/2026: rascunho gravado às 18:40, passo
    // parado por horas). Depois da saída, um prazo curto para o resto da saída chegar; passado ele, o grupo da CLI é
    // encerrado e a chamada termina com o que veio.
    child.once('exit', (code, signal) => {
      const prazo = setTimeout(() => {
        if (settled) return
        matarGrupo('SIGKILL')
        child.stdout?.destroy()
        child.stderr?.destroy()
        finish({ stdout, stderr, code, signal })
      }, prazoSaidaDepoisDoExit())
      prazo.unref()
      child.once('close', () => clearTimeout(prazo))
    })
    child.stdin.once('error', (error) => {
      inputError = error
    })

    // Cancelamento e limite de tempo chegam pelo abortSignal da chamada. SIGTERM primeiro; se a CLI
    // não sair no prazo de cortesia, SIGKILL, para a fila de uma CLI por vez não ficar presa.
    let killTimer: NodeJS.Timeout | undefined
    child.once('close', () => {
      if (killTimer) clearTimeout(killTimer)
      options.signal?.removeEventListener('abort', abort)
    })
    const matarGrupo = (sinal: NodeJS.Signals) => {
      if (child.pid !== undefined) {
        try {
          process.kill(-child.pid, sinal)
          return
        } catch {}
      }
      child.kill(sinal)
    }
    const abort = () => {
      matarGrupo('SIGTERM')
      killTimer = setTimeout(() => matarGrupo('SIGKILL'), KILL_GRACE_MS)
      killTimer.unref()
    }
    if (options.signal) {
      if (options.signal.aborted) abort()
      else options.signal.addEventListener('abort', abort, { once: true })
    }

    child.stdin.end(input)
  })
}

/** Todo texto de um valor JSON: folhas string em qualquer profundidade; string que é JSON serializado também é aberta. */
export function textosDe(valor: unknown, saida: string[] = [], fundo = 0): string[] {
  if (fundo > 8) return saida
  if (typeof valor === 'string') {
    saida.push(valor)
    const t = valor.trim()
    if (t.startsWith('{') || t.startsWith('[')) {
      try {
        textosDe(JSON.parse(t), saida, fundo + 1)
      } catch {}
    }
  } else if (Array.isArray(valor)) {
    for (const item of valor) textosDe(item, saida, fundo + 1)
  } else if (valor !== null && typeof valor === 'object') {
    for (const item of Object.values(valor)) textosDe(item, saida, fundo + 1)
  }
  return saida
}

const CAMPOS_DE_MENSAGEM = ['error', 'result', 'errors', 'message', 'error_message', 'errorMessage']

/** Os textos de um campo de mensagem: string, lista, ou objeto com `message`/`error`/`result` aninhado. */
function textosDoCampo(valor: unknown, fundo = 0): string[] {
  if (fundo > 4) return []
  if (typeof valor === 'string') return valor.trim() ? [valor] : []
  if (Array.isArray(valor)) return valor.flatMap((item) => textosDoCampo(item, fundo + 1))
  const registro = asRecord(valor)
  return registro ? CAMPOS_DE_MENSAGEM.flatMap((campo) => textosDoCampo(registro[campo], fundo + 1)) : []
}

/**
 * O que o envelope de erro do claude diz, em texto legível: `error` (código curto, como `rate_limit`), `result` (a
 * mensagem, como `You've hit your 5-hour limit · resets 2:50am (...)`), `errors` e `message`, inclusive aninhados.
 * Só se não houver nenhum texto cai para o envelope serializado.
 */
export function claudeErrorMessage(payload: unknown): string {
  const partes = textosDoCampo(payload)
  return partes.length ? [...new Set(partes)].join(': ') : mensagemDe(payload)
}

function claudeEnvelopeError(stdout: string): unknown {
  try {
    const payload = asRecord(JSON.parse(stdout))
    return payload && property(payload, 'is_error') === true ? payload : undefined
  } catch {
    return undefined
  }
}

/**
 * Consumo real de uma chamada, lido do envelope da CLI. Existe porque o motor precisa medir o custo por capítulo e por
 * papel (rota /plot/livros/:livro/consumo).
 */
export type Consumo = {
  modelo: string
  input_tokens: number
  cache_creation_input_tokens: number
  cache_read_input_tokens: number
  output_tokens: number
  total_cost_usd?: number
  /** Telemetria do escritor-agente (stream-json): arquivos lidos, editados e turnos. */
  arquivosLidos?: string[]
  arquivosEditados?: string[]
  turnos?: number
}

/** Cerca do escritor-agente (PLANO-PROSA-VIVA Passo 1): pasta do livro só de leitura via `--add-dir` + `--settings`. */
export type AgenteClaude = { addDir: string; settings: string; /** Lista de `--tools`; padrão: leitura, Write e Edit. */ ferramentas?: string }

function numero(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined
}

/** `usage` e `total_cost_usd` do JSON do claude. Sem `usage` no envelope, `undefined` (o recibo grava null). */
function consumoDoClaude(payload: RecordValue, modelo: string): Consumo | undefined {
  const usage = asRecord(property(payload, 'usage'))
  if (!usage) return undefined
  const custo = numero(property(payload, 'total_cost_usd'))
  return {
    modelo,
    input_tokens: numero(usage.input_tokens) ?? 0,
    cache_creation_input_tokens: numero(usage.cache_creation_input_tokens) ?? 0,
    cache_read_input_tokens: numero(usage.cache_read_input_tokens) ?? 0,
    output_tokens: numero(usage.output_tokens) ?? 0,
    ...(custo === undefined ? {} : { total_cost_usd: custo }),
  }
}

/** Agy: só lê um objeto `usage` com os mesmos nomes do claude, no `result` ou no evento; sem ele, `undefined` (recibo grava null). Não inventa campos. */
function consumoDoAgy(value: RecordValue | undefined, payload: RecordValue, modelo: string): Consumo | undefined {
  const usage = asRecord(property(value, 'usage')) ?? asRecord(property(payload, 'usage'))
  if (!usage) return undefined
  const campos = [usage.input_tokens, usage.cache_creation_input_tokens, usage.cache_read_input_tokens, usage.output_tokens]
  if (!campos.some((c) => numero(c) !== undefined)) return undefined
  return consumoDoClaude({ usage, total_cost_usd: property(payload, 'total_cost_usd') }, modelo)
}

export type RespostaDaCli = { texto: string; consumo?: Consumo }

function parseClaude(cli: CliName, result: ChildResult, modelo: string): RespostaDaCli {
  if (result.code !== 0) {
    let payload: RecordValue | undefined
    try {
      payload = asRecord(JSON.parse(result.stdout))
    } catch {
      payload = undefined
    }
    if (payload) throwRefusalIfPresent(cli, [payload], claudeErrorMessage(payload))
    failedExit(cli, result, claudeEnvelopeError, claudeErrorMessage)
  }
  let payload: RecordValue | undefined
  try {
    payload = asRecord(JSON.parse(result.stdout))
  } catch {
    throw new Error(result.stdout || 'Saída truncada da CLI claude')
  }
  if (!payload) throw new Error('Saída truncada da CLI claude: envelope ausente')
  const text = stringProperty(payload, 'result')
  throwRefusalIfPresent(cli, [payload], text ?? claudeErrorMessage(payload))
  // Envelope de erro com saída 0: os campos decidem primeiro; sem campo que decida, vale também o texto (conta, cota),
  // como na saída diferente de zero (`failedExit`). Os campos do envelope são os de `statusEstruturado`.
  if (property(payload, 'is_error') === true) throwClassified(cli, payload, true, claudeErrorMessage(payload))
  if (text === undefined) throw new Error('Saída truncada da CLI claude: campo result ausente')
  if (!text.trim()) throw new Error('Resposta vazia da CLI claude: o motor não aceita texto vazio como resposta')
  return { texto: text, consumo: consumoDoClaude(payload, modelo) }
}

/**
 * Parser do `--output-format stream-json` do escritor-agente: o texto é o `result` final; a telemetria
 * (arquivos lidos/editados, turnos) sai dos blocos `tool_use` das mensagens do assistente.
 */
function parseClaudeStream(result: ChildResult, modelo: string): RespostaDaCli {
  const eventos: RecordValue[] = []
  for (const linha of result.stdout.split(/\r?\n/).filter(Boolean)) {
    try {
      const valor = asRecord(JSON.parse(linha))
      if (valor) eventos.push(valor)
    } catch {}
  }
  const resultado = [...eventos].reverse().find((e) => property(e, 'type') === 'result')
  if (!resultado) failedExit('claude', result, claudeEnvelopeError, claudeErrorMessage)
  if (result.code !== 0 || property(resultado, 'is_error') === true) {
    // O evento `rate_limit_event` (visto nas transcrições do Claude Code, não confirmado no stdout daqui) traz `resetsAt`:
    // se vier, acompanha o resultado para a espera de cota (inngest/reinicio-da-cota.ts). Opcional: sem ele, vale o texto.
    const limite = eventos.find((e) => property(e, 'type') === 'rate_limit_event' && asRecord(property(e, 'rate_limit_info')))
    const info = limite ? asRecord(property(limite, 'rate_limit_info')) : undefined
    throwClassified('claude', info ? { ...resultado, rate_limit_info: info } : resultado, true, stringProperty(resultado, 'result') ?? claudeErrorMessage(resultado))
  }
  const texto = resultado ? stringProperty(resultado, 'result') : undefined
  if (!texto?.trim()) throw new Error('Resposta vazia da CLI claude (stream-json): evento result ausente')
  // Recusa do modelo na mensagem final do agente (a intimidade pode recusar sem editar nada): mesmo sinal do modo sem ferramentas.
  throwRefusalIfPresent('claude', [resultado], texto)
  const arquivosLidos: string[] = []
  const arquivosEditados: string[] = []
  for (const evento of eventos) {
    if (property(evento, 'type') !== 'assistant') continue
    const mensagem = asRecord(property(evento, 'message'))
    const conteudo = property(mensagem, 'content')
    if (!Array.isArray(conteudo)) continue
    for (const bloco of conteudo) {
      const b = asRecord(bloco)
      if (!b || property(b, 'type') !== 'tool_use') continue
      const nome = stringProperty(b, 'name')
      const entrada = asRecord(property(b, 'input'))
      const alvo = stringProperty(entrada, 'file_path') ?? stringProperty(entrada, 'path') ?? stringProperty(entrada, 'pattern')
      if (!nome || !alvo) continue
      if (nome === 'Write' || nome === 'Edit') arquivosEditados.push(alvo)
      else if (nome === 'Read' || nome === 'Grep' || nome === 'Glob') arquivosLidos.push(alvo)
    }
  }
  const turnos = resultado ? numero(property(resultado, 'num_turns')) : undefined
  const consumo = consumoDoClaude(resultado ?? {}, modelo)
  return {
    texto,
    consumo: consumo
      ? { ...consumo, arquivosLidos, arquivosEditados, ...(turnos === undefined ? {} : { turnos }) }
      : undefined,
  }
}

/** Troca a chamada única (`--output-format json --tools ''`) pelo agente cercado do Passo 1. */
function argumentosAgenteClaude(base: readonly string[], agente: AgenteClaude): string[] {
  const semPar = (atual: readonly string[], flag: string) => {
    const i = atual.indexOf(flag)
    return i >= 0 ? [...atual.slice(0, i), ...atual.slice(i + 2)] : [...atual]
  }
  const semTools = semPar(base, '--tools')
  return [
    ...semPar(semTools, '--output-format'),
    '--output-format', 'stream-json',
    '--verbose',
    '--tools', agente.ferramentas ?? 'Read,Grep,Glob,Write,Edit',
    '--restricted',
    '--permission-prompts', 'none',
    '--permission-mode', 'dontAsk',
    '--add-dir', agente.addDir,
    '--settings', agente.settings,
  ]
}

function agyEnvelopeError(stdout: string): unknown {
  let terminalError: unknown
  for (const line of stdout.split(/\r?\n/).filter(Boolean)) {
    if (line.startsWith('AGY_ERROR:')) {
      try {
        terminalError = JSON.parse(line.slice('AGY_ERROR:'.length).trim())
      } catch {
        terminalError = line
      }
      continue
    }
    let payload: RecordValue | undefined
    try {
      payload = asRecord(JSON.parse(line))
    } catch {
      continue
    }
    if (!payload || stringProperty(payload, 'event') !== 'result') continue
    const value = asRecord(property(payload, 'result'))
    if (stringProperty(value, 'status') !== 'SUCCESS') return [property(value, 'error'), terminalError, value ?? payload]
  }
  return terminalError
}

function agyRefusal(stdout: string): RefusalSignal | undefined {
  let terminalError: unknown
  for (const line of stdout.split(/\r?\n/).filter(Boolean)) {
    if (line.startsWith('AGY_ERROR:')) {
      try {
        terminalError = JSON.parse(line.slice('AGY_ERROR:'.length).trim())
      } catch {
        terminalError = line
      }
      continue
    }
    let payload: RecordValue | undefined
    try {
      payload = asRecord(JSON.parse(line))
    } catch {
      continue
    }
    if (!payload || stringProperty(payload, 'event') !== 'result') continue
    const value = asRecord(property(payload, 'result'))
    const response = stringProperty(value, 'response')
    const signal = refusalSignal([value, payload], response)
    if (signal) return signal
  }
  return refusalSignal([terminalError], terminalError === undefined ? '' : mensagemDe(terminalError))
}

function parseAgy(cli: CliName, result: ChildResult, modelo: string): RespostaDaCli {
  const recusa = agyRefusal(result.stdout)
  if (recusa) throw new ProviderRefusalError(cli, recusa.reason, recusa.data)
  if (result.code !== 0) failedExit(cli, result, agyEnvelopeError)
  let response: string | undefined
  let consumo: Consumo | undefined
  let terminalError: unknown
  for (const line of result.stdout.split(/\r?\n/).filter(Boolean)) {
    if (line.startsWith('AGY_ERROR:')) {
      try {
        terminalError = JSON.parse(line.slice('AGY_ERROR:'.length).trim())
      } catch {
        terminalError = line
      }
      continue
    }
    let payload: RecordValue | undefined
    try {
      payload = asRecord(JSON.parse(line))
    } catch {
      continue
    }
    if (!payload || stringProperty(payload, 'event') !== 'result') continue
    const value = asRecord(property(payload, 'result'))
    if (stringProperty(value, 'status') !== 'SUCCESS') {
      const detalhe = property(value, 'error') ?? terminalError ?? value ?? payload
      throwClassified(cli, [value, terminalError], false, mensagemDe(detalhe))
    }
    response = stringProperty(value, 'response')
    consumo = consumoDoAgy(value, payload, modelo)
  }
  if (response === undefined) throw new Error('Saída truncada da CLI agy: evento result ausente')
  throwRefusalIfPresent(cli, [], response)
  if (!response.trim()) throw new Error('Resposta vazia da CLI agy: o motor não aceita texto vazio como resposta')
  return { texto: response, consumo }
}

/**
 * Chaves de API que a CLI leria no lugar do login da assinatura, e que por isso não chegam a ela. Cobrar na API paga
 * por token o que a assinatura já cobre.
 * - claude: `ANTHROPIC_API_KEY` (nota original do adaptador).
 * - agy: `GEMINI_API_KEY`, `GOOGLE_API_KEY`, `GOOGLE_GENAI_API_KEY` e `GOOGLE_GENERATIVE_AI_API_KEY`, as variáveis das
 *   chaves do Gemini/Google (a última é a do provider Google do AI SDK). `agy --help` (v1.5.20) não lista variável de
 *   ambiente nenhuma; os nomes são os que as tarefas da auditoria cega mandaram retirar, e não foi confirmado que o agy
 *   lê todos.
 */
export const CHAVES_DE_API_RETIRADAS: Record<CliName, readonly string[]> = {
  claude: ['ANTHROPIC_API_KEY'],
  agy: ['GEMINI_API_KEY', 'GOOGLE_API_KEY', 'GOOGLE_GENAI_API_KEY', 'GOOGLE_GENERATIVE_AI_API_KEY'],
}

function childEnvironment(cli: CliName): NodeJS.ProcessEnv {
  const retiradas = CHAVES_DE_API_RETIRADAS[cli]
  return Object.fromEntries(Object.entries(process.env).filter(([key]) => !retiradas.includes(key)))
}

export function erroDeSessaoAusente(erro: unknown): boolean {
  const msg = erro instanceof Error ? erro.message : String(erro ?? '')
  return /no conversation found with session id|session.*not found|could not find session|invalid session|conversation.*not found|sess[aã]o.*n[aã]o encontrada|n[aã]o existe.*sess[aã]o/i.test(
    msg,
  )
}

export function argumentosSessaoClaude(
  base: readonly string[],
  systemPrompt: string | undefined,
  sessao: { sessionId?: string; resumeSessionId?: string; forkSession?: boolean } = {},
  systemPromptFlag = '--system-prompt',
): string[] {
  if (sessao.resumeSessionId) {
    const args = [...base.filter((a) => a !== '--no-session-persistence'), '--resume', sessao.resumeSessionId]
    if (sessao.forkSession) args.push('--fork-session')
    if (sessao.sessionId) args.push('--session-id', sessao.sessionId)
    return args
  }
  if (sessao.sessionId) {
    const semNoPersist = [...base.filter((a) => a !== '--no-session-persistence'), '--session-id', sessao.sessionId]
    return systemPromptFlag && systemPrompt ? [...semNoPersist, systemPromptFlag, systemPrompt] : semNoPersist
  }
  return systemPromptFlag && systemPrompt ? [...base, systemPromptFlag, systemPrompt] : [...base]
}

async function invoke(
  options: CliModelOptions,
  prompt: string,
  systemPrompt?: string,
  signal?: AbortSignal,
  cwdPedido?: string,
  sessao?: { sessionId?: string; resumeSessionId?: string; forkSession?: boolean },
  agente?: AgenteClaude,
): Promise<RespostaDaCli> {
  // Conta já recusada e marcada no banco: não abre processo nem pasta, e devolve o mesmo erro não repetível.
  // Confere dentro da fila, depois da chamada anterior terminar.
  const marca = options.semMarcaDeConta ? undefined : await marcaDe(options.cli)
  if (marca) {
    throw new CliCallError({
      cli: options.cli,
      message: `CLI ${options.cli} indisponível por conta desde ${marca.em.toISOString()}: ${marca.motivo}`,
      url: `cli://${options.cli}`,
      statusCode: marca.statusCode,
      responseBody: marca.motivo,
      isRetryable: false,
    })
  }
  // O agy roda na raiz do livro (`cwdPedido`) para ler arquivos, ou em pasta vazia temporária quando não exige `cwd`.
  // O claude roda sem ferramentas (`--tools ''`), numa pasta vazia fixa fora de git: assim o `# Environment` não traz
  // aviso de worktree/`git stash` do repositório do motor, e `--resume` continua achando a sessão no mesmo `cwd`.
  let cwd: string | undefined
  let temporaryDirectory: string | undefined
  if (options.cli === 'agy') {
    if (cwdPedido !== undefined) {
      if (!isAbsolute(cwdPedido) || !(await stat(cwdPedido).then((s) => s.isDirectory(), () => false))) {
        throw new Error(`Pasta de trabalho inválida para o agy: ${cwdPedido}`)
      }
      cwd = cwdPedido
    } else if (options.exigirCwd) {
      throw new Error('O agy precisa da pasta do livro como pasta de trabalho (cwd); a chamada não a trouxe')
    } else {
      temporaryDirectory = await mkdtemp(join(tmpdir(), 'plot-motor-agy-'))
      cwd = temporaryDirectory
    }
  } else if (options.cli === 'claude' && agente) {
    // Escritor-agente: cwd é a pasta de trabalho da run (dossiê + rascunho), obrigatória e existente.
    if (!cwdPedido || !isAbsolute(cwdPedido) || !(await stat(cwdPedido).then((s) => s.isDirectory(), () => false))) {
      throw new Error(`O escritor-agente precisa da pasta de trabalho da run como cwd: ${cwdPedido ?? '(ausente)'}`)
    }
    cwd = cwdPedido
  } else if (options.cli === 'claude') {
    cwd = cwdPedido ?? join(tmpdir(), `plot-claude-${process.getuid?.() ?? 'user'}`)
    await mkdir(cwd, { recursive: true })
  }

  try {
    const baseBruta = typeof options.args === 'function' ? options.args(cwd) : options.args
    const base = options.cli === 'claude' && agente ? argumentosAgenteClaude(baseBruta, agente) : baseBruta
    const args =
      options.cli === 'claude'
        ? argumentosSessaoClaude(base, systemPrompt, sessao, options.systemPromptFlag)
        : options.systemPromptFlag && systemPrompt
          ? [...base, options.systemPromptFlag, systemPrompt]
          : base
    const promptFinal = !options.systemPromptFlag && systemPrompt ? `${systemPrompt}\n\n${prompt}` : prompt
    const input = options.encodeInput ? options.encodeInput(promptFinal) : promptFinal
    const result = await runChild(options.command, args, input, { cwd, signal, env: childEnvironment(options.cli) })
    try {
      return options.cli === 'claude'
        ? agente
          ? parseClaudeStream(result, options.modelId)
          : parseClaude(options.cli, result, options.modelId)
        : parseAgy(options.cli, result, options.modelId)
    } catch (erro) {
      // Cota: guarda o começo do stdout e do stderr da chamada, para diagnosticar o próximo caso (cota_info.bruto).
      if (CliCallError.isInstance(erro) && erro.statusCode === 429 && !erro.bruto) {
        erro.bruto = { stdout: result.stdout.slice(0, 2000), stderr: result.stderr.slice(0, 2000) }
        erro.saidaCompleta = { stdout: result.stdout.slice(0, 20_000), stderr: result.stderr.slice(0, 20_000) }
      }
      throw erro
    }
  } catch (erro) {
    // Conta recusada nesta chamada: a marca vai para o banco antes de o erro seguir (indisponibilidade.ts).
    if (!options.semMarcaDeConta && CliCallError.isInstance(erro) && (erro.statusCode === 401 || erro.statusCode === 403)) {
      await marcar(options.cli, erro.message, erro.statusCode)
    }
    throw erro
  } finally {
    if (temporaryDirectory) await rm(temporaryDirectory, { recursive: true, force: true })
  }
}

export type CliGenerateOptions = {
  prompt: string
  systemPrompt?: string
  abortSignal?: AbortSignal
  timeoutMs?: number
  cwd?: string
  sessionId?: string
  resumeSessionId?: string
  forkSession?: boolean
  agente?: AgenteClaude
}

export type CliGenerateResult = {
  texto: string
  consumo?: Consumo
  modelId: string
}

export type CliModel = {
  readonly cli: CliName
  readonly provider: string
  readonly modelId: string
  gerar(opcoes: CliGenerateOptions): Promise<CliGenerateResult>
}

export function createCliModel(options: CliModelOptions): CliModel {
  return {
    cli: options.cli,
    provider: `plot/${options.cli}`,
    modelId: options.modelId,
    gerar(opcoes: CliGenerateOptions): Promise<CliGenerateResult> {
      return comVagaDeCli(async () => {
        const sinalDeTempo = opcoes.timeoutMs !== undefined ? AbortSignal.timeout(opcoes.timeoutMs) : undefined
        const abortSignal =
          opcoes.abortSignal && sinalDeTempo
            ? AbortSignal.any([opcoes.abortSignal, sinalDeTempo])
            : (opcoes.abortSignal ?? sinalDeTempo)
        const { texto, consumo } = await invoke(options, opcoes.prompt, opcoes.systemPrompt, abortSignal, opcoes.cwd, {
          sessionId: opcoes.sessionId,
          resumeSessionId: opcoes.resumeSessionId,
          forkSession: opcoes.forkSession,
        }, opcoes.agente)
        return { texto, ...(consumo === undefined ? {} : { consumo }), modelId: options.modelId }
      }, opcoes.abortSignal)
    },
  }
}
