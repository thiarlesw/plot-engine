// Cliente mínimo da API local do Inngest (só ensaio), com a chave de ensaio.
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const RAIZ_DO_REPO = fileURLToPath(new URL('../../', import.meta.url))
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { URL_INNGEST } from '../../src/inngest/cliente'

const executar = promisify(execFile)

export const CHAVE_ASSINATURA = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef'
export const CHAVE_EVENTO = 'prova-local'

export type RunResumo = {
  id: string
  status: string
  functionID?: string
  functionId?: string
  output?: unknown
  error?: unknown
  trigger?: { eventIds?: string[] }
}

type RespostaRuns = { data?: RunResumo[] }

type EventoResumo = { id: string; name: string; data?: Record<string, unknown> }

type RespostaEventos = { data?: EventoResumo[] }

async function api<T>(caminho: string, init?: RequestInit): Promise<T> {
  const resposta = await fetch(`${URL_INNGEST}${caminho}`, {
    ...init,
    headers: {
      authorization: `Bearer ${CHAVE_ASSINATURA}`,
      'content-type': 'application/json',
      ...(init?.headers ?? {}),
    },
  })
  const texto = await resposta.text()
  if (!resposta.ok) throw new Error(`API Inngest ${caminho} respondeu ${resposta.status}: ${texto}`)
  return (texto ? JSON.parse(texto) : {}) as T
}

export type ResultadoEnvio = { data?: { eventId: string }; ids?: string[]; status?: number }

/** Envia evento com a chave de ensaio, sem SDK e sem cloud. */
export function enviarEvento(nome: string, data: Record<string, unknown>, id?: string): Promise<ResultadoEnvio> {
  return api<ResultadoEnvio>('/e/prova-local', {
    method: 'POST',
    body: JSON.stringify({ name: nome, data, ...(id ? { id } : {}) }),
  })
}

export function idDoEvento(envio: ResultadoEnvio): string {
  const id = envio.data?.eventId ?? envio.ids?.[0]
  if (!id) throw new Error(`Envio sem id de evento: ${JSON.stringify(envio)}`)
  return id
}

export async function listarRuns(functionId?: string): Promise<RunResumo[]> {
  const busca = new URLSearchParams({ limit: '100' })
  if (functionId) busca.set('function_id', functionId)
  const r = await api<RespostaRuns>(`/v2/runs?${busca}`)
  return r.data ?? []
}

export async function obterRun(runId: string): Promise<RunResumo | undefined> {
  const r = await api<{ data?: RunResumo } | RunResumo>(`/v2/runs/${runId}?include=output`)
  if ('data' in r) return r.data
  if ('id' in r && 'status' in r) return r
  return undefined
}

export async function obterTrace(runId: string): Promise<unknown> {
  return api<unknown>(`/v2/runs/${runId}/trace?include=output`)
}

export async function runsDoEvento(eventId: string): Promise<RunResumo[]> {
  const r = await api<RespostaRuns>(`/v2/events/${eventId}/runs?limit=40&include=output`)
  return r.data ?? []
}

/** Espera a run terminar e ter o output terminal; o status pode chegar antes do trace/output. */
export async function esperarRunDoEvento(eventId: string, timeoutMs = 30_000): Promise<RunResumo> {
  const inicio = Date.now()
  let ultimas: RunResumo[] = []
  while (Date.now() - inicio < timeoutMs) {
    ultimas = await runsDoEvento(eventId)
    const terminal = ultimas.find((r) => ['COMPLETED', 'FAILED', 'CANCELLED', 'SKIPPED'].includes(r.status))
    if (terminal) {
      const detalhe = (await obterRun(terminal.id)) ?? terminal
      if (detalhe.output !== undefined) return detalhe
    }
    await new Promise((r) => setTimeout(r, 250))
  }
  throw new Error(`run do evento ${eventId} não chegou a estado terminal com output: ${JSON.stringify(ultimas)}`)
}

/** Espera qualquer run de uma função cujo gatilho tenha o id de evento conhecido. */
export async function esperarRunDoEventoNaFuncao(
  eventId: string,
  functionId: string,
  timeoutMs = 30_000,
): Promise<RunResumo> {
  const run = await esperarRunDoEvento(eventId, timeoutMs)
  const completa = await obterRun(run.id)
  if (!completa) return run
  return completa
}

export async function rerunsDoEvento(eventId: string): Promise<RunResumo[]> {
  return runsDoEvento(eventId)
}

/** Rerun nativo. Caminho documentado em /docs/platform/manage/rerun-function-runs. */
export async function rerun(runId: string, deStep?: string): Promise<string> {
  const { stdout } = await executar(
    join(RAIZ_DO_REPO, 'node_modules/.bin/inngest-cli'),
    [
      'api',
      '--api-host',
      URL_INNGEST,
      '--signing-key',
      CHAVE_ASSINATURA,
      '--raw',
      'rerun',
      runId,
      ...(deStep ? ['--from-step', deStep] : []),
    ],
    { timeout: 30_000 },
  )
  const resposta = JSON.parse(stdout) as { data?: { runId?: string }; runId?: string }
  const novo = resposta.data?.runId ?? resposta.runId
  if (!novo) throw new Error(`rerun sem novo runId: ${stdout}`)
  return novo
}

/** Espera a run do rerun terminar e ter o output; a lista e o status não bastam. */
export async function esperarRunPorId(runId: string, timeoutMs = 30_000): Promise<RunResumo> {
  const inicio = Date.now()
  let ultima: RunResumo | undefined
  while (Date.now() - inicio < timeoutMs) {
    ultima = await obterRun(runId)
    if (ultima && ['COMPLETED', 'FAILED', 'CANCELLED', 'SKIPPED'].includes(ultima.status) && ultima.output !== undefined) return ultima
    await new Promise((r) => setTimeout(r, 250))
  }
  throw new Error(`run ${runId} não chegou a estado terminal com output: ${JSON.stringify(ultima)}`)
}

/** Lista eventos por nome para achar o run de rerun quando necessário. */
export async function listarEventos(nome?: string): Promise<EventoResumo[]> {
  const busca = new URLSearchParams({ limit: '50' })
  if (nome) busca.set('name', nome)
  const r = await api<RespostaEventos>(`/v2/events?${busca}`)
  return r.data ?? []
}