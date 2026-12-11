// o texto que vai ser gravado, antes do step que grava. Devolve a continuidade a gravar. Se a chamada falha, ou se o
// resultado é recusado duas vezes (o reenvio é o de `chamarEstruturadoInngest`), fica a continuidade do último parecer
// do auditor, que era o comportamento anterior, com um aviso. Cancelamento da run não vira aviso: sobe.
import { acumularContinuidade, projetarContinuidade, type CapituloAceito, type DeltaDeContinuidade } from '../livro/continuidade'
import { continuidadeSchema } from '../livro/parecer'
import { pedidoRegistrador } from '../livro/pedidos'
import { validarRegistro } from '../livro/validacao'
import { chamarEstruturadoInngest, type StepToolsBasico } from './chamada-estruturada'
import type { TipoDeRun } from './runs'

export type RegistroDeContinuidade = { continuidade: DeltaDeContinuidade; origem: 'registrador' | 'auditor'; aviso?: string }

const ERROS_QUE_SOBEM = new Set(['ExecucaoInterrompidaError', 'AbortError'])

export async function registrarContinuidade(args: {
  step: StepToolsBasico
  contarPasso?: () => void
  sessaoId: string
  inngestRunId: string
  livro: string
  tipo: TipoDeRun
  capitulo: string
  /** Sufixo único do step e da identidade do recibo (`registrar<sufixo>`). */
  sufixo: string
  rodada: number
  dossie: string
  texto: string
  aceitos: readonly CapituloAceito[]
  ordem: number
  /** Continuidade do último parecer do auditor sobre este texto: é a que fica se o registrador falhar. */
  doAuditor: DeltaDeContinuidade
  /** Continuidade já aceita deste mesmo capítulo, quando ele é regravado: entra na conferência item a item. */
  continuidadeAnterior?: DeltaDeContinuidade
  /** Quem registrou a `continuidadeAnterior` (`quemRegistrouOAceite`), para o aviso de item que sumiu nomear. */
  anteriorRegistradaPor?: string
}): Promise<RegistroDeContinuidade> {
  const { step, contarPasso, sessaoId, inngestRunId, livro, tipo, capitulo, sufixo, rodada, dossie, texto, aceitos, ordem, doAuditor, continuidadeAnterior, anteriorRegistradaPor } = args
  try {
    const acumulada = acumularContinuidade(aceitos, { antesDaOrdem: ordem })
    const { valor } = await chamarEstruturadoInngest({
      step,
      contarPasso,
      sessaoId,
      inngestRunId,
      livro,
      tipo,
      identidade: { run: sessaoId, step: `registrar${sufixo}`, efeito: 'registrar', rodada, papel: 'registrador' },
      stepId: `registrar${sufixo}`,
      prompt: pedidoRegistrador({ dossie, texto, continuidadeAceita: projetarContinuidade(aceitos, ordem), continuidadeAnterior }),
      schema: continuidadeSchema,
      conferir: (delta) => validarRegistro({ delta, candidato: texto, acumulada, continuidadeAnterior, anteriorRegistradaPor }),
    })
    return { continuidade: valor, origem: 'registrador' }
  } catch (erro) {
    const nome = erro instanceof Error ? erro.name : ''
    if (ERROS_QUE_SOBEM.has(nome)) throw erro
    const motivo = erro instanceof Error ? erro.message : String(erro)
    return {
      continuidade: doAuditor,
      origem: 'auditor',
      aviso: `Capítulo ${capitulo}: o registrador da memória falhou, e a continuidade gravada é a do último parecer do auditor (sem fatos-novos.md deste capítulo). Motivo: ${motivo}`,
    }
  }
}
