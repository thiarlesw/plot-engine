// Retomada automática de sub-run da esteira do livro. Falha técnica ou de formato (o auditor que responde fora do
// formato duas vezes, CLI que cai, rede) o motor resolve sozinho: a esteira retoma a sub-run, que reaproveita os recibos
// válidos e pede de novo só o que falhou. Não é regra de qualidade, só de resistência.
import { marcas } from '../models/indisponibilidade'
import { statusPorTexto } from '../models/cli-model'
import type { RunRegistrada } from './runs'

/**
 * Máximo de retomadas automáticas por sub-run; depois disso a esteira falha como antes e o autor decide.
 * `PLOT_RETOMADAS_AUTOMATICAS` muda o teto (os testes de integração que provam a falha e a retomada à mão usam 0).
 */
export const MAX_RETOMADAS_AUTOMATICAS = (() => {
  const n = Number(process.env.PLOT_RETOMADAS_AUTOMATICAS)
  return Number.isInteger(n) && n >= 0 && process.env.PLOT_RETOMADAS_AUTOMATICAS !== '' && process.env.PLOT_RETOMADAS_AUTOMATICAS !== undefined ? n : 2
})()

/** Espera entre a falha e a retomada, para uma falha transitória (CLI, rede) não se repetir na hora. */
export const ESPERA_ENTRE_RETOMADAS = '2m'

/**
 * Sub-run retomada à mão durante a espera da retomada automática: a esteira não a invoca de novo e confere o estado
 * dela a cada `ESPERA_POR_RETOMADA_DE_FORA`, até `MAX_ESPERAS_POR_RETOMADA_DE_FORA` vezes (12 h, o mesmo prazo do invoke).
 */
export const ESPERA_POR_RETOMADA_DE_FORA = '10m'
export const MAX_ESPERAS_POR_RETOMADA_DE_FORA = 72

export type RetomadaAutomatica = { subrun: string; motivo: string; quando: string }

export type DecisaoDeRetomada = { retomar: true } | { retomar: false; motivo: string }

/**
 * Decide se a esteira retoma sozinha a sub-run parada. Não retoma: cancelamento (é do autor); erro de conta, de
 * autenticação ou de cota do claude (401/403/429: não se resolvem com uma nova chamada, e o motor já os trata à parte em
 * models/cli-model.ts e models/indisponibilidade.ts); e sub-run que já gastou as retomadas.
 */
export async function decidirRetomadaAutomatica(
  sub: Pick<RunRegistrada, 'sessaoId' | 'estado'>,
  erro: string,
  anteriores: readonly RetomadaAutomatica[] | undefined,
): Promise<DecisaoDeRetomada> {
  if (sub.estado !== 'falhou' && sub.estado !== 'expirada') return { retomar: false, motivo: `estado "${sub.estado}" não se retoma sozinho` }
  const feitas = (anteriores ?? []).filter((r) => r.subrun === sub.sessaoId).length
  if (feitas >= MAX_RETOMADAS_AUTOMATICAS) {
    return { retomar: false, motivo: `já tentou ${feitas} vezes retomar sozinho` }
  }
  if (statusPorTexto(erro) !== undefined) return { retomar: false, motivo: 'erro de conta, autenticação ou cota da CLI' }
  // A marca no banco vale mesmo quando o texto do erro não a revela (a conta foi recusada em outra chamada).
  if ((await marcas()).length > 0) return { retomar: false, motivo: 'CLI marcada como indisponível por conta' }
  return { retomar: true }
}
