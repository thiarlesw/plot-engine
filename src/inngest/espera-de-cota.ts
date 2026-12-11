// Cota esgotada (HTTP 429) dentro da run, com o mecanismo nativo do Inngest (REVISAO-INNGEST.md, item 3).
//
// O step pago captura o 429 e devolve um sinal em vez de lançar; fora do step, a run grava até quando espera e espera com
// `step.waitForEvent` (evento `plot/cota.liberada` da mesma CLI, com timeout até a hora prevista), e repete a chamada num
// step de id novo. A doc do Inngest (flow-control/concurrency) diz que `step.sleep()`, `step.sleepUntil()`,
// `step.waitForEvent()` e `step.invoke()` "do not use a slot while they wait", então a espera não ocupa vaga de
// concorrência. Por que não `step.sleepUntil`: um sleep não acorda antes da hora, e em 11/12/2026 a cota voltou e a run
// dormiu mais 45 minutos; o evento (POST /plot/cota/liberar) acorda a run na hora, e o timeout mantém o comportamento
// antigo se ninguém mandar nada. Nada aqui é vigia próprio: o relógio é o do Inngest, e o SQLite só guarda o que o painel
// do motor mostra (`plot_runs.cota_ate`/`cota_info`). Por que não `RetryAfterError`: as tentativas por step existem só
// para o desligamento do motor (inngest/repeticao.ts); todo outro erro de step é definitivo, para ninguém repetir às cegas
// uma chamada paga. A espera também não gasta tentativa de step.
//
// 401/403 não passam por aqui: a CLI marca a conta em `plot_indisponibilidade` (models/indisponibilidade.ts) e o erro
// segue, porque conta recusada não se resolve com o tempo. Só o 429 espera.
//
// Prazo: quando a CLI informa a hora em que a cota volta (`resetsAt` no envelope, se vier, ou o texto `resets 6:50am
// (America/Sao_Paulo)`; inngest/reinicio-da-cota.ts), a run dorme até lá mais 2 minutos. Sem horário reconhecível (ou
// no passado, ou a mais de 8 dias), a espera é progressiva e configurável: começa em PLOT_COTA_ESPERA_INICIAL_MS
// (15 min), dobra a cada tentativa até PLOT_COTA_ESPERA_MAXIMA_MS (2 h). Das duas formas a espera conta como uma
// tentativa, e a run desiste depois de PLOT_COTA_TENTATIVAS esperas (24). Ao desistir, a run falha como antes e fica
// retomável.
import { CliCallError, claudeErrorMessage, textosDe } from '../models/cli-model'
import { prepararTabelaRuns } from './ciclo-estado'
import { MARGEM_DA_COTA_MS, reinicioDaCota, resetsAtDoJson } from './reinicio-da-cota'

export const MARCA_COTA = '__plotCotaEsgotada'

export type BrutoDaCota = { stdout: string; stderr: string }

export type SinalDeCota = {
  [MARCA_COTA]: true
  cli: string
  motivo: string
  /** `resetsAt` do envelope, em ms de epoch. */
  resetsAt?: number
  /** Todo o texto que a CLI devolveu (envelope inteiro, stdout e stderr), para o leitor do horário. */
  textoDoHorario?: string
  bruto?: BrutoDaCota
}

export type AguardandoCota = {
  cli: string
  motivo: string
  ate: string
  tentativa: number
  desde: string
  /** De onde veio `ate`: horário informado pela CLI, ou o backoff. */
  origem?: 'resetsAt' | 'texto' | 'backoff'
  /** Até 2000 caracteres do stdout e do stderr da chamada que deu 429, para diagnóstico. */
  bruto?: BrutoDaCota
}

/** Evento que acorda as runs que esperam a cota de uma CLI (`data.cli`). */
export const EVENTO_COTA_LIBERADA = 'plot/cota.liberada'

export type StepComEspera = {
  run: <T>(id: string, fn: () => Promise<T> | T) => Promise<T>
  waitForEvent: (id: string, opts: { event: string; timeout: Date | string | number; if?: string }) => Promise<unknown>
}

const ESPERA_INICIAL_PADRAO_MS = 15 * 60_000
const ESPERA_MAXIMA_PADRAO_MS = 2 * 60 * 60_000
const TENTATIVAS_PADRAO = 24

function numeroDoAmbiente(nome: string, padrao: number): number {
  const valor = Number(process.env[nome])
  return Number.isFinite(valor) && valor > 0 ? valor : padrao
}

/** Quanto esperar antes da tentativa `n` (1, 2, 3...): dobra a cada vez, até o teto. */
export function esperaDeCotaMs(n: number): number {
  const inicial = numeroDoAmbiente('PLOT_COTA_ESPERA_INICIAL_MS', ESPERA_INICIAL_PADRAO_MS)
  const maxima = Math.max(inicial, numeroDoAmbiente('PLOT_COTA_ESPERA_MAXIMA_MS', ESPERA_MAXIMA_PADRAO_MS))
  return Math.min(inicial * 2 ** Math.max(0, n - 1), maxima)
}

export function tentativasDeCota(): number {
  return Math.floor(numeroDoAmbiente('PLOT_COTA_TENTATIVAS', TENTATIVAS_PADRAO))
}

/** O erro é a cota esgotada de uma CLI (CliCallError 429 de models/cli-model.ts)? */
export function sinalDeCota(erro: unknown): SinalDeCota | undefined {
  if (!CliCallError.isInstance(erro) || erro.statusCode !== 429) return undefined
  const cli = erro.url.startsWith('cli://') ? erro.url.slice('cli://'.length) : erro.url
  const bruto = erro.bruto
  const completa = erro.saidaCompleta ?? bruto
  const resetsAt = resetsAtDoJson(erro.data) ?? resetsAtDoStdout(completa?.stdout)
  // O motivo é o texto legível da CLI. Se a mensagem ainda for um JSON (envelope serializado), vale o texto dos campos.
  const legivel = /^\s*[{[]/.test(erro.message) ? claudeErrorMessage(parseOuUndefined(erro.message) ?? erro.data) : erro.message
  const motivo = (/^\s*[{[]/.test(legivel) ? (textosDe(erro.data).find((t) => /\b(?:limit|resets?|quota)\b/i.test(t)) ?? legivel) : legivel).slice(0, 500)
  // Para o horário, procura em tudo: mensagem, todos os campos de texto do envelope e o stdout/stderr bruto.
  const textoDoHorario = [erro.message, ...textosDe(erro.data), ...(completa ? [completa.stdout, completa.stderr, ...textosDe(completa.stdout)] : [])].join('\n').slice(0, 20_000)
  return {
    [MARCA_COTA]: true,
    cli,
    motivo,
    textoDoHorario,
    ...(resetsAt === undefined ? {} : { resetsAt }),
    ...(bruto ? { bruto: { stdout: bruto.stdout.slice(0, 2000), stderr: bruto.stderr.slice(0, 2000) } } : {}),
  }
}

function parseOuUndefined(texto: string): unknown {
  try {
    return JSON.parse(texto)
  } catch {
    return undefined
  }
}

/** `resetsAt` no stdout bruto: um envelope JSON ou eventos stream-json, um por linha. */
function resetsAtDoStdout(stdout: string | undefined): number | undefined {
  if (!stdout) return undefined
  for (const trecho of [stdout, ...stdout.split(/\r?\n/)]) {
    const valor = parseOuUndefined(trecho)
    const achado = valor === undefined ? undefined : resetsAtDoJson(valor)
    if (achado !== undefined) return achado
  }
  return undefined
}

function ehSinal(valor: unknown): valor is SinalDeCota {
  return typeof valor === 'object' && valor !== null && (valor as Record<string, unknown>)[MARCA_COTA] === true
}

export async function registrarEsperaDeCota(sessaoId: string, espera: AguardandoCota): Promise<void> {
  const banco = await prepararTabelaRuns()
  await banco.execute({
    sql: `UPDATE plot_runs SET cota_ate = ?, cota_info = ?, atualizado_em = ? WHERE sessao_id = ?`,
    args: [espera.ate, JSON.stringify(espera), new Date().toISOString(), sessaoId],
  })
}

export async function limparEsperaDeCota(sessaoId: string): Promise<void> {
  const banco = await prepararTabelaRuns()
  await banco.execute({ sql: `UPDATE plot_runs SET cota_ate = NULL, cota_info = NULL WHERE sessao_id = ? AND cota_ate IS NOT NULL`, args: [sessaoId] })
}

/**
 * `step.run(stepId, fn)` de uma chamada paga, que atravessa a cota esgotada: no 429, grava a espera, aguarda com
 * `step.waitForEvent` (evento ou hora prevista, o que vier primeiro) e repete em `${stepId}:cota-t<n>`. O sucesso da primeira tentativa devolve exatamente o que
 * `step.run(stepId, fn)` devolveria (o estado memorizado de runs antigas continua valendo).
 */
export async function passoPago<T>(args: {
  step: StepComEspera
  stepId: string
  sessaoId: string
  fn: () => Promise<T>
  contarPasso?: () => void
}): Promise<T> {
  const { step, stepId, sessaoId, fn, contarPasso } = args
  const limite = tentativasDeCota()
  for (let tentativa = 0; ; tentativa++) {
    const id = tentativa === 0 ? stepId : `${stepId}:cota-t${tentativa}`
    if (tentativa > 0) contarPasso?.()
    const resultado = await step.run(id, async (): Promise<T | SinalDeCota> => {
      try {
        return await fn()
      } catch (erro) {
        const sinal = sinalDeCota(erro)
        if (sinal) return sinal
        throw erro
      }
    })
    if (!ehSinal(resultado)) {
      if (tentativa > 0) {
        contarPasso?.()
        await step.run(`${stepId}:cota-fim`, () => limparEsperaDeCota(sessaoId))
      }
      return resultado as T
    }
    if (tentativa >= limite) {
      contarPasso?.()
      await step.run(`${stepId}:cota-desistiu`, () => limparEsperaDeCota(sessaoId))
      throw new Error(
        `Cota da CLI ${resultado.cli} esgotada (HTTP 429) depois de ${limite} espera(s) em ${stepId}: ${resultado.motivo}. A run fica retomável.`,
      )
    }
    const proxima = tentativa + 1
    contarPasso?.()
    const ate = await step.run(`${stepId}:cota-t${proxima}:marcar`, async () => {
      const agora = new Date()
      const reinicio = reinicioDaCota({ resetsAt: resultado.resetsAt, texto: resultado.textoDoHorario ?? resultado.motivo }, agora)
      const espera: AguardandoCota = {
        cli: resultado.cli,
        motivo: resultado.motivo,
        ate: new Date(reinicio ? reinicio.instante.getTime() + MARGEM_DA_COTA_MS : agora.getTime() + esperaDeCotaMs(proxima)).toISOString(),
        tentativa: proxima,
        desde: agora.toISOString(),
        origem: reinicio?.origem ?? 'backoff',
        ...(resultado.bruto ? { bruto: resultado.bruto } : {}),
      }
      await registrarEsperaDeCota(sessaoId, espera)
      return espera.ate
    })
    contarPasso?.()
    // Id novo (`:aguardar`, não o antigo `:esperar` do sleepUntil): runs que já dormem no código antigo não se confundem.
    // Chegando o evento ou vencendo o timeout (`null`), segue igual: tenta a chamada de novo e conta a tentativa.
    await step.waitForEvent(`${stepId}:cota-t${proxima}:aguardar`, {
      event: EVENTO_COTA_LIBERADA,
      timeout: new Date(ate),
      if: `async.data.cli == ${JSON.stringify(resultado.cli)}`,
    })
  }
}
