// Quem repete e quem falha de vez, com o mecanismo do próprio Inngest (retries por step + NonRetriableError +
// RetryAfterError + middleware `wrapStepHandler`/`wrapFunctionHandler` do SDK 4.27).
//
// Antes, as três funções rodavam com `retries: 0` para que ninguém repetisse às cegas uma chamada paga de 8 a 45 min
// (REVISAO-INNGEST.md, "O que está bem feito"). O preço apareceu na queda real de 07/12/2026: desligar o motor no meio
// de um step pago matava a run, porque sem tentativa sobrando o Inngest não tinha como repetir o step. A documentação
// do `connect` diz que o desligamento é um protocolo de dreno ("on SIGTERM it stops accepting new steps, lets
// in-flight ones finish"), e que o step morto no meio "retries elsewhere" (blog "The queue is durable, your worker is
// not"; deploying-functions/connect, estado CLOSING). Repetir exige tentativa sobrando, e "each `step.run` call has its
// own retry count" (primitives/step-run).
//
// Regra daqui:
// - Desligamento do motor (DesligamentoDoMotorError, ou qualquer erro de step enquanto o processo encerra) vira
//   `RetryAfterError`: retentável, com uma espera curta para o Inngest não queimar tentativas enquanto o motor volta.
// - Todo outro erro vira `NonRetriableError` (subclasse que conserva nome, mensagem e pilha do original): falha a run
//   na primeira vez, como com `retries: 0`. O `onFailure` continua vendo o nome original (ExecucaoInterrompidaError etc.).
// - Erro que já é NonRetriableError, RetryAfterError ou StepError (step que já falhou de vez) passa como veio.
import { Middleware, NonRetriableError, RetryAfterError, StepError } from 'inngest'
import { ehDesligamento, MOTIVO_DESLIGAMENTO, motorEncerrando } from './desligamento'

/**
 * Tentativas por step. Com o erro definitivo para tudo que não é desligamento, elas só se gastam com desligamentos do
 * motor no mesmo step (ou com o worker sumido, que o Inngest conta como tentativa): 20 é o teto do SDK.
 */
export const TENTATIVAS_POR_STEP = 20

/** Espera antes de o Inngest repetir o step interrompido pelo desligamento. */
export const ESPERA_APOS_DESLIGAMENTO_MS = 15_000

/** Erro definitivo que conserva o nome do original, para o `onFailure` e o painel continuarem dizendo o que houve. */
export class FalhaDefinitivaError extends NonRetriableError {
  constructor(original: Error) {
    super(original.message, { cause: original })
    this.name = original.name
    if (original.stack) this.stack = original.stack
  }
}

/** Interrupção pelo desligamento: retentável, com o nome próprio no painel do Inngest. */
export class RepetirDepoisDoDesligamentoError extends RetryAfterError {
  constructor(original: unknown) {
    super(original instanceof Error ? original.message : MOTIVO_DESLIGAMENTO, ESPERA_APOS_DESLIGAMENTO_MS, { cause: original })
    this.name = 'DesligamentoDoMotorError'
  }
}

export function classificarErroParaOInngest(erro: unknown): unknown {
  if (erro instanceof NonRetriableError || erro instanceof RetryAfterError || erro instanceof StepError) return erro
  if (ehDesligamento(erro) || motorEncerrando()) return new RepetirDepoisDoDesligamentoError(erro)
  return new FalhaDefinitivaError(erro instanceof Error ? erro : new Error(String(erro)))
}

export class RepeticaoSoNoDesligamento extends Middleware.BaseMiddleware {
  readonly id = 'plot-repeticao-so-no-desligamento'

  override async wrapStepHandler({ next }: Middleware.WrapStepHandlerArgs): Promise<unknown> {
    try {
      return await next()
    } catch (erro) {
      throw classificarErroParaOInngest(erro)
    }
  }

  override async wrapFunctionHandler({ next }: Middleware.WrapFunctionHandlerArgs): Promise<unknown> {
    try {
      return await next()
    } catch (erro) {
      throw classificarErroParaOInngest(erro)
    }
  }
}
