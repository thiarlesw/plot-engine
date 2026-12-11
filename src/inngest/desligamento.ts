// Desligamento do motor no meio de um step (SIGTERM/SIGINT em main.ts).
//
// Queda real de 07/12/2026 (/tmp/plot-livro-0707, P11 em `auditar-r0`): o encerramento abortava a chamada paga com
// `ExecucaoInterrompidaError`, o step falhava, e com `retries: 0` a run do Inngest morria em `Failed`. O `onFailure`
// ignorava esse erro de propósito (ele também serve ao cancelamento), e o estado local ficava `em_execucao` para
// sempre. O desligamento não é falha da run: o step tem de ser repetido quando o motor volta. Por isso ele ganha erro
// próprio, que a middleware `repeticao.ts` deixa retentável, enquanto todo outro erro continua definitivo.
//
// Este módulo não importa nada do motor para poder ser usado pelo cliente Inngest sem ciclo de importação.

export const MOTIVO_DESLIGAMENTO = 'serviço encerrando'

export class DesligamentoDoMotorError extends Error {
  constructor(mensagem = MOTIVO_DESLIGAMENTO) {
    super(mensagem)
    this.name = 'DesligamentoDoMotorError'
  }
}

let encerrando = false

/** Marca que o processo está desligando: chamada paga que comece depois disso já nasce abortada. */
export function marcarMotorEncerrando(): void {
  encerrando = true
}

export function motorEncerrando(): boolean {
  return encerrando
}

/** Só para testes de unidade que reaproveitam o mesmo processo. */
export function reiniciarMarcaDeEncerramento(): void {
  encerrando = false
}

export function ehDesligamento(erro: unknown): boolean {
  return erro instanceof DesligamentoDoMotorError || (erro instanceof Error && erro.name === 'DesligamentoDoMotorError')
}
