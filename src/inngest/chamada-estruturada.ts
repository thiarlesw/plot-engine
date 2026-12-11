// Helper compartilhado para chamadas estruturadas no Inngest com recibo, validação fora do step
// e um único reenvio com erro anexado.
import type { z } from 'zod'
import {
  avaliarRespostaEstruturada,
  pagarChamadaEstruturada,
  pedidoComErro,
  procurarReenvioEstruturadoValido,
  type Identidade,
  type OpcoesDeGeracao,
} from '../livro/chamada'
import type { RegistradorDeLog } from '../models/indisponibilidade'
import { invalidarRecibo } from '../recibo'
import { passoPago, type StepComEspera } from './espera-de-cota'
import { exigirDonaAtiva, limparMarcaDeDesligamento, registrarAbortDaSessao, type TipoDeRun } from './runs'

export type StepToolsBasico = StepComEspera

export const loggerInngest: RegistradorDeLog = {
  getLogger: () => ({
    warn: (mensagem: string) => console.warn(mensagem),
  }),
}

export async function comCancelamentoDaRun<T>(
  sessaoId: string,
  livro: string,
  tipo: TipoDeRun,
  inngestRunId: string,
  fn: (abortSignal: AbortSignal) => Promise<T>,
): Promise<T> {
  const { signal, liberar } = registrarAbortDaSessao(sessaoId)
  try {
    await exigirDonaAtiva(sessaoId, livro, tipo, inngestRunId)
    // O Inngest repetiu o step que o desligamento interrompeu: a run não está perdida (runs.ts, reconciliarRunOrfa).
    await limparMarcaDeDesligamento(sessaoId)
    return await fn(signal)
  } finally {
    liberar()
  }
}

export async function chamarEstruturadoInngest<T>(args: {
  step: StepToolsBasico
  contarPasso?: () => void
  logger?: RegistradorDeLog
  sessaoId: string
  inngestRunId: string
  livro: string
  tipo: TipoDeRun
  identidade: Identidade
  stepId: string
  prompt: string
  schema: z.ZodType<T>
  conferir?: (valor: T) => string[]
  opcoes?: OpcoesDeGeracao
}): Promise<{ valor: T; texto: string; reenviado: boolean }> {
  const { step, contarPasso, logger = loggerInngest, sessaoId, inngestRunId, livro, tipo, identidade, stepId, prompt, schema, conferir, opcoes } = args

  contarPasso?.()
  const previa = await step.run(`${stepId}:previo`, () =>
    procurarReenvioEstruturadoValido({ identidade, prompt, schema, conferir }),
  )
  if (previa) {
    const lidoPrevia = avaliarRespostaEstruturada(previa.texto, schema, conferir)
    if ('valor' in lidoPrevia) return { valor: lidoPrevia.valor, texto: previa.texto, reenviado: true }
  }

  contarPasso?.()
  const primeira = await passoPago({
    step,
    stepId,
    sessaoId,
    contarPasso,
    fn: () =>
      comCancelamentoDaRun(sessaoId, livro, tipo, inngestRunId, (abortSignal) =>
        pagarChamadaEstruturada(logger, identidade, prompt, { ...opcoes, abortSignal }),
      ),
  })

  const a = avaliarRespostaEstruturada(primeira.texto, schema, conferir)
  if ('valor' in a) return { valor: a.valor, texto: primeira.texto, reenviado: false }
  contarPasso?.()
  await step.run(`${stepId}:invalidar-1`, () => invalidarRecibo(primeira.chave))

  contarPasso?.()
  const segunda = await passoPago({
    step,
    stepId: `${stepId}:reenvio`,
    sessaoId,
    contarPasso,
    fn: () =>
      comCancelamentoDaRun(sessaoId, livro, tipo, inngestRunId, (abortSignal) =>
        pagarChamadaEstruturada(
          logger,
          { ...identidade, efeito: `${identidade.efeito}:reenvio` },
          pedidoComErro(prompt, a.erros, primeira.texto),
          { ...opcoes, abortSignal },
        ),
      ),
  })

  const b = avaliarRespostaEstruturada(segunda.texto, schema, conferir)
  if ('valor' in b) return { valor: b.valor, texto: segunda.texto, reenviado: true }
  contarPasso?.()
  await step.run(`${stepId}:invalidar-2`, () => invalidarRecibo(segunda.chave))

  throw new Error(
    `O ${identidade.papel} respondeu fora do formato duas vezes (${identidade.efeito}). Primeira resposta: ${a.erros.join(' ')} Segunda: ${b.erros.join(' ')} As duas respostas pagas estão nos recibos, marcadas como inválidas; o time-travel pede de novo.`,
  )
}
