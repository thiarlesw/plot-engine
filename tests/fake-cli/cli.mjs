// CLI falsa para os testes e para a prova no serviço. Faz o papel de `claude` e `agy`: confere o
// argv e a entrada que o motor realmente manda, registra cada chamada e responde conforme um roteiro.
// Uso: `cli.mjs <claude|agy> <args da CLI...>`, chamada por um script com o nome da CLI.
// Pasta de trabalho: $FAKE_DIR ou a pasta deste arquivo, com `roteiro.json` (entrada) e `chamadas.jsonl` (saída).
import { appendFileSync, existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const [cli, ...args] = process.argv.slice(2)
const pasta = process.env.FAKE_DIR ?? dirname(fileURLToPath(import.meta.url))
const falhar = (mensagem) => {
  console.error(`CLI falsa (${cli}): ${mensagem}`)
  process.exit(91)
}
const tem = (...esperados) => esperados.every((v) => args.includes(v))
const depoisDe = (flag) => {
  const i = args.indexOf(flag)
  return i === -1 ? undefined : args[i + 1]
}

let entrada = ''
for await (const pedaco of process.stdin) entrada += pedaco

// Quem é o papel: o prompt do sistema de cada papel começa com o título do prompt do papel.
let sistema
let usuario = entrada
const arquivoSessoes = join(pasta, 'sessoes.json')
const lerSessoes = () => (existsSync(arquivoSessoes) ? JSON.parse(readFileSync(arquivoSessoes, 'utf-8')) : {})
const salvarSessao = (id, nomePapel) => {
  const atual = lerSessoes()
  atual[id] = nomePapel
  writeFileSync(arquivoSessoes, JSON.stringify(atual))
}

const papelEh = (val) => val
let papel
const sessionId = cli === 'claude' ? depoisDe('--session-id') : undefined
const resumeSessionId = cli === 'claude' ? depoisDe('--resume') : undefined
const forkSession = cli === 'claude' && tem('--fork-session')

if (cli === 'agy') {
  let envelope
  try {
    const linhas = entrada.trim().split('\n')
    if (linhas.length !== 1) falhar('entrada do agy não é uma linha')
    envelope = JSON.parse(linhas[0])
  } catch {
    falhar('entrada do agy não é JSON')
  }
  if (envelope.event !== 'user' || typeof envelope.message?.content !== 'string') falhar('envelope do agy inválido')
  sistema = envelope.message.content
  usuario = envelope.message.content
} else if (cli === 'claude' && resumeSessionId) {
  if (tem('--no-session-persistence')) falhar('claude com --resume não deve enviar --no-session-persistence')
  if (sessionId && !forkSession) falhar('claude só deve combinar --resume e --session-id com --fork-session')
  if (depoisDe('--system-prompt')) falhar('claude com --resume não deve reenviar --system-prompt')
  const sessoes = lerSessoes()
  papel = sessoes[resumeSessionId]
  if (!papel) falhar(`sessão de --resume não iniciada: ${resumeSessionId}`)
  if (sessionId) {
    if (sessoes[sessionId]) {
      console.error(`Error: Session ID ${sessionId} is already in use.`)
      process.exit(1)
    }
    salvarSessao(sessionId, papel)
  }
} else {
  if (cli === 'claude' && sessionId && tem('--no-session-persistence')) {
    falhar('claude com --session-id não deve enviar --no-session-persistence')
  }
  if (cli === 'claude' && sessionId) {
    const sessoes = lerSessoes()
    if (sessoes[sessionId]) {
      console.error(`Error: Session ID ${sessionId} is already in use.`)
      process.exit(1)
    }
  }
  sistema = depoisDe('--system-prompt')
  if (!sistema) falhar('prompt de sistema ausente')
}

if (!papel) {
  const achado = /^# (Escritor|Auditor factual|Auditor de voz|Auditor|Revisor de ato|Revisor|Intimidade|Registrador)$/m.exec(sistema)
  if (!achado) falhar('papel não identificado no prompt de sistema')
  papel = papelEh(achado[1].toLowerCase())
  if (cli === 'claude' && sessionId) salvarSessao(sessionId, papel)
}

if (cli === 'agy' && papel !== 'revisor de ato') falhar(`agy não atende o papel ${papel}`)
if (!usuario.trim()) falhar('entrada vazia')

if (cli === 'claude') {
  const agente = args.includes('--restricted')
  if (agente) {
    if (!tem('-p', '--safe-mode', '--setting-sources', '--restricted', '--permission-prompts', 'none', '--permission-mode', 'dontAsk', '--add-dir', '--settings', '--verbose')) falhar('argv claude agente inválido')
    if (depoisDe('--output-format') !== 'stream-json') falhar('agente deve usar --output-format stream-json')
    if (!(depoisDe('--tools') ?? '').includes('Read')) falhar('agente deve declarar as ferramentas de arquivo em --tools')
    if (papel !== 'escritor' && papel !== 'intimidade' && papel !== 'revisor de ato') falhar('o modo agente é só dos papéis escritor, intimidade e revisor de ato')
    if (papel === 'revisor de ato') {
      // Revisor de ato (Opus pelo claude): só lê a pasta do livro; Write e Edit negados em tudo, sem Bash.
      if ((depoisDe('--tools') ?? '') !== 'Read,Grep,Glob') falhar(`o revisor de ato deve rodar só com Read,Grep,Glob: ${depoisDe('--tools')}`)
      const raiz = process.cwd()
      if (depoisDe('--add-dir') !== raiz) falhar('--add-dir do revisor de ato não é a pasta de trabalho')
      if (!readdirSync(raiz).includes('livro.json')) falhar('cwd do revisor de ato não é a raiz de um livro')
      const ajustes = JSON.parse(depoisDe('--settings'))
      const allow = ajustes.permissions?.allow ?? []
      const deny = ajustes.permissions?.deny ?? []
      if (allow.some((r) => /^(Write|Edit|Bash)/.test(r))) falhar('allow do revisor de ato libera escrita')
      for (const regra of ['Write', 'Edit', `Write(//${raiz}/**)`, `Edit(//${raiz}/**)`]) if (!deny.includes(regra)) falhar(`deny do revisor de ato sem ${regra}`)
    }
    // A intimidade edita com Edit e não tem Write (Passo 3 do PLANO-PROSA-VIVA); o escritor segue com os dois.
    const ferramentas = (depoisDe('--tools') ?? '').split(',')
    if (papel === 'intimidade' && (ferramentas.includes('Write') || !ferramentas.includes('Edit'))) falhar(`a intimidade deve rodar com Edit e sem Write: ${ferramentas.join(',')}`)
    if (papel === 'escritor' && !ferramentas.includes('Write')) falhar('o escritor deve rodar com Write')
  } else if (!tem('-p', '--output-format', 'json', '--tools', '', '--safe-mode', '--setting-sources')) {
    falhar('argv claude inválido')
  }
  if (depoisDe('--setting-sources') !== '') falhar('--setting-sources deve ser vazio')
  if (!sessionId && !resumeSessionId && !tem('--no-session-persistence')) {
    falhar('argv claude sem --no-session-persistence nem sessão')
  }
  // Sonnet apenas para quem não escreve prosa (registrador, auditor factual e o auditor da releitura de ato, este desde
  // 10/12/2026 por cota); Opus para todos os demais papéis (M8).
  const modelos =
    papel === 'registrador' || papel === 'auditor factual' || papel === 'auditor'
      ? ['sonnet']
      : ['opus']
  if (!modelos.includes(depoisDe('--model'))) falhar(`claude deveria usar --model ${modelos.join(' ou ')} para o ${papel}`)
  // Esforço sempre explícito: alto para auditor, escritor (médio permitido só no teste soEscrita) e revisor-forte; médio para os outros.
  const esforcoEsperado =
    papel === 'revisor de ato'
      ? ['high']
      : papel === 'escritor' || papel === 'revisor'
        ? ['high', 'medium']
        : ['medium']
  if (!esforcoEsperado.includes(depoisDe('--effort'))) {
    falhar(`claude deveria usar --effort ${esforcoEsperado.join(' ou ')} para o ${papel}`)
  }
  if (process.env.ANTHROPIC_API_KEY !== undefined) falhar('ANTHROPIC_API_KEY não foi removida')
}
if (cli === 'agy') {
  if (!tem('--input-format', 'stream-json', '--output-format', 'stream-json', '--sandbox', '--settings', '--add-dir')) falhar('argv agy inválido')
  if (depoisDe('--model') !== 'gemini-4-neon-high') falhar('modelo do agy inválido')
  if (args.includes('--mode') || args.includes('--dangerously-skip-permissions')) falhar('flag proibida no agy')
  const ajustes = JSON.parse(depoisDe('--settings'))
  const raiz = process.cwd()
  if (ajustes.toolPermission === 'strict' || ajustes.toolPermission === 'always-proceed') falhar('toolPermission do agy bloquearia a leitura ou liberaria tudo')
  if (depoisDe('--add-dir') !== raiz) falhar('--add-dir não é a pasta de trabalho')
  if (!ajustes.permissions?.allow?.includes(`read_file(${raiz})`)) falhar('agy sem allow de leitura da raiz do livro')
  for (const regra of ['write_file(*)', 'command(*)', 'read_url(*)', 'execute_url(*)', 'mcp(*)']) if (!ajustes.permissions?.deny?.includes(regra)) falhar(`deny do agy sem ${regra}`)
  if (ajustes.permissions?.deny?.includes('read_file(*)') || ajustes.permissions?.allow?.some((r) => r === 'read_file(*)' || r.startsWith('write_file'))) falhar('allow/deny de leitura do agy fora do combinado')
  if (!readdirSync(raiz).includes('livro.json')) falhar('cwd do agy não é a raiz de um livro')
  for (const chave of ['GEMINI_API_KEY', 'GOOGLE_API_KEY', 'GOOGLE_GENAI_API_KEY', 'GOOGLE_GENERATIVE_AI_API_KEY']) if (process.env[chave] !== undefined) falhar(`${chave} não foi removida`)
}

const registro = join(pasta, 'chamadas.jsonl')
let anteriores = []
try {
  anteriores = readFileSync(registro, 'utf-8').split('\n').filter(Boolean).map((l) => JSON.parse(l))
} catch {}
const indice = anteriores.filter((c) => c.evento === 'inicio' && c.cli === cli && c.papel === papel).length
const roteiro = JSON.parse(readFileSync(join(pasta, 'roteiro.json'), 'utf-8'))
const comportamento = roteiro[`${cli}:${papel}`]?.[indice]
const envKeys = Object.keys(process.env)
appendFileSync(registro, `${JSON.stringify({ evento: 'inicio', cli, papel, indice, args, sessionId, resumeSessionId, forkSession, temSystemPrompt: depoisDe('--system-prompt') !== undefined, usuario, cwd: process.cwd(), pid: process.pid, envKeys, em: Date.now() })}\n`)
if (!comportamento) falhar(`chamada ${indice} de ${cli}:${papel} sem comportamento no roteiro`)

// Filho que demora a morrer no SIGTERM (segunda auditoria contra o Bun, achado 4): grava a hora da morte e sai depois do atraso.
if (comportamento.atrasoSigtermMs) {
  process.on('SIGTERM', () => {
    setTimeout(() => {
      appendFileSync(registro, `${JSON.stringify({ evento: 'morte', cli, papel, indice, pid: process.pid, em: Date.now() })}\n`)
      process.exit(143)
    }, comportamento.atrasoSigtermMs)
  })
}

if (comportamento.esperaMs) await new Promise((r) => setTimeout(r, comportamento.esperaMs))

const texto = typeof comportamento.texto === 'string' ? comportamento.texto : JSON.stringify(comportamento.json)
if (comportamento.tipo === 'conta') {
  // Conta suspensa: o que o claude real devolve (`account_on_hold`) e o equivalente das outras CLIs.
  if (cli === 'claude' && args.includes('--restricted')) console.log(JSON.stringify({ type: 'result', subtype: 'error', is_error: true, result: 'account_on_hold' }))
  else if (cli === 'claude') console.log(JSON.stringify({ is_error: true, error: 'account_on_hold', result: 'account_on_hold' }))
  if (cli === 'agy') {
    console.log(JSON.stringify({ event: 'result', result: { status: 'ERROR', error: 'authentication_failed' } }))
    process.exitCode = 3
  }
} else if (comportamento.tipo === 'erro') {
  // Falha comum, sem campo de conta nem de cota: a run falha (retries: 0). Desde a espera de cota no Inngest
  // (inngest/espera-de-cota.ts), o 429 não serve mais para provocar falha: a run dorme e tenta de novo.
  console.error('falha transitória da CLI falsa')
  process.exitCode = 1
} else if (comportamento.tipo === 'sessao_ausente') {
  if (cli === 'claude' && args.includes('--restricted')) {
    console.log(JSON.stringify({ type: 'result', subtype: 'error', is_error: true, result: 'No conversation found with session ID' }))
    process.exitCode = 1
  } else if (cli === 'claude') {
    console.log(JSON.stringify({ is_error: true, error: 'session_not_found', result: 'No conversation found with session ID' }))
    process.exitCode = 1
  }
} else if (comportamento.tipo === 'cota') {
  if (cli === 'claude' && args.includes('--restricted')) console.log(JSON.stringify({ type: 'result', subtype: 'error', is_error: true, result: '429 quota exceeded' }))
  else if (cli === 'claude') console.log(JSON.stringify({ is_error: true, error: 'rate_limit', result: '429 quota exceeded' }))
  if (cli === 'agy') {
    console.log('AGY_ERROR: ' + JSON.stringify({ status: 'RESOURCE_EXHAUSTED', error_code: 429, retryable: true }))
    console.log(JSON.stringify({ event: 'result', result: { status: 'ERROR', response: '', error: 'Individual quota reached' } }))
    process.exitCode = 3
  }
} else {
  if (cli === 'claude' && args.includes('--restricted')) {
    // Escritor-agente: o texto do roteiro vai para rascunho.md na pasta de trabalho; a saída é stream-json.
    // Revisor de ato: não grava nada; a resposta é o parecer (o texto do roteiro) e o stream registra as leituras.
    const usage = comportamento.usage ?? { input_tokens: 10, cache_creation_input_tokens: 200, cache_read_input_tokens: 3000, output_tokens: 50 }
    const destino = join(process.cwd(), 'rascunho.md')
    if (papel === 'revisor de ato') {
      console.log(JSON.stringify({ type: 'system', subtype: 'init', session_id: '' }))
      console.log(JSON.stringify({ type: 'assistant', message: { content: [{ type: 'tool_use', name: 'Read', input: { file_path: join(process.cwd(), 'livro.json') } }] } }))
      console.log(JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result: texto, total_cost_usd: comportamento.custo ?? 0.0123, num_turns: 2, usage }))
      appendFileSync(registro, `${JSON.stringify({ evento: 'fim', cli, papel, indice })}\n`)
      process.exit(0)
    }
    // `edicoes: [{ antes, depois }]` no roteiro: troca só esse trecho do rascunho.md existente, como o Edit (o resto fica byte a byte).
    const edita = Array.isArray(comportamento.edicoes)
    if (edita) {
      let atual = readFileSync(destino, 'utf-8')
      for (const { antes, depois } of comportamento.edicoes) {
        if (!atual.includes(antes)) falhar(`Edit: trecho não encontrado no rascunho.md: ${antes}`)
        atual = atual.replace(antes, () => depois)
      }
      writeFileSync(destino, atual)
    } else {
      writeFileSync(destino, texto)
    }
    console.log(JSON.stringify({ type: 'system', subtype: 'init', session_id: sessionId ?? resumeSessionId ?? '' }))
    console.log(JSON.stringify({ type: 'assistant', message: { content: [{ type: 'tool_use', name: edita ? 'Edit' : 'Write', input: { file_path: destino } }] } }))
    console.log(JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result: comportamento.mensagem ?? 'capítulo escrito em rascunho.md', total_cost_usd: comportamento.custo ?? 0.0123, num_turns: 2, usage }))
  } else if (cli === 'claude') {
    const usage = comportamento.usage ?? { input_tokens: 10, cache_creation_input_tokens: 200, cache_read_input_tokens: 3000, output_tokens: 50 }
    console.log(JSON.stringify({ is_error: false, result: texto, usage, total_cost_usd: comportamento.custo ?? 0.0123 }))
  }
  if (cli === 'agy') console.log(JSON.stringify({ event: 'result', result: { status: 'SUCCESS', response: texto } }))
}
appendFileSync(registro, `${JSON.stringify({ evento: 'fim', cli, papel, indice })}\n`)
