// Quando a cota da CLI volta, lido do que a própria CLI informou no 429 (sem dependência nova: só Intl e Date).
//
// Duas fontes, nesta ordem:
// 1. `resetsAt` estruturado (epoch em segundos, como em `rate_limit_info` das transcrições do Claude Code), em qualquer
//    ponto do JSON do envelope. Campo opcional: o envelope de `claude -p` não foi confirmado com CLI real aqui.
// 2. O texto da mensagem: `You've hit your 5-hour limit · resets 6:50am (America/Sao_Paulo)` (visto em 10/12/2026).
//    O limite semanal deve ter a mesma forma com outro nome e pode trazer data (`resets Dec 14, 6am (...)`).
//
// Sem horário reconhecível, no passado ou a mais de 8 dias, devolve `undefined` e quem chama mantém o backoff.

/** Margem depois do instante informado, para a cota já ter voltado quando a run acordar. */
export const MARGEM_DA_COTA_MS = 2 * 60_000
const HORIZONTE_MAXIMO_MS = 8 * 24 * 60 * 60_000

const MESES = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec']

function numeroDeEpoch(valor: unknown): number | undefined {
  const n = typeof valor === 'number' ? valor : typeof valor === 'string' && /^\d+(\.\d+)?$/.test(valor.trim()) ? Number(valor) : NaN
  if (!Number.isFinite(n) || n <= 0) return undefined
  return n > 1e11 ? n : n * 1000 // acima de 1e11 já é milissegundos
}

/** O primeiro `resetsAt` (ou `resets_at`) do JSON, em milissegundos de epoch. */
export function resetsAtDoJson(valor: unknown, fundo = 0): number | undefined {
  if (fundo > 6 || valor === null || typeof valor !== 'object') return undefined
  if (Array.isArray(valor)) {
    for (const item of valor) {
      const achado = resetsAtDoJson(item, fundo + 1)
      if (achado !== undefined) return achado
    }
    return undefined
  }
  for (const [chave, v] of Object.entries(valor)) {
    if (/^resets_?at$/i.test(chave)) {
      const ms = numeroDeEpoch(v)
      if (ms !== undefined) return ms
    }
  }
  for (const v of Object.values(valor)) {
    const achado = resetsAtDoJson(v, fundo + 1)
    if (achado !== undefined) return achado
  }
  return undefined
}

/** Diferença (ms) entre a hora de parede de `fuso` e o UTC em `instante`. Lança RangeError se o fuso não existir. */
function deslocamentoDoFuso(instante: number, fuso: string): number {
  const partes = new Intl.DateTimeFormat('en-US', {
    timeZone: fuso,
    hourCycle: 'h23',
    year: 'numeric',
    month: 'numeric',
    day: 'numeric',
    hour: 'numeric',
    minute: 'numeric',
    second: 'numeric',
  }).formatToParts(new Date(instante))
  const p = (tipo: string) => Number(partes.find((x) => x.type === tipo)?.value)
  return Date.UTC(p('year'), p('month') - 1, p('day'), p('hour'), p('minute'), p('second')) - Math.floor(instante / 1000) * 1000
}

/** Instante UTC (ms) em que a hora de parede dada ocorre em `fuso`. Duas passadas cobrem a troca de horário de verão. */
function instanteNoFuso(ano: number, mes: number, dia: number, hora: number, minuto: number, fuso: string): number {
  const alvo = Date.UTC(ano, mes, dia, hora, minuto)
  let utc = alvo - deslocamentoDoFuso(alvo, fuso)
  utc = alvo - deslocamentoDoFuso(utc, fuso)
  return utc
}

function dataNoFuso(instante: number, fuso: string): { ano: number; mes: number; dia: number } {
  const d = new Date(instante + deslocamentoDoFuso(instante, fuso))
  return { ano: d.getUTCFullYear(), mes: d.getUTCMonth(), dia: d.getUTCDate() }
}

const PADRAO_TEXTO =
  /resets?\s+(?:on\s+)?(?:(?:(?<m1>[a-z]{3})[a-z]*\.?\s+(?<d1>\d{1,2})|(?<d2>\d{1,2})\s+(?<m2>[a-z]{3})[a-z]*\.?)(?:st|nd|rd|th)?\s*(?:,|at|@)?\s*)?(?<h>\d{1,2})(?::(?<min>\d{2}))?\s*(?<ap>am|pm)\b(?:\s*\((?<tz>[^)]+)\))?/i

/** O instante (ms) do `resets ...` da mensagem, o próximo no futuro em relação a `agora`; `undefined` se não reconhecer. */
export function reinicioDoTexto(texto: string, agora: number): number | undefined {
  const m = PADRAO_TEXTO.exec(texto)
  if (!m?.groups) return undefined
  const g = m.groups
  const hora12 = Number(g.h)
  const minuto = g.min === undefined ? 0 : Number(g.min)
  if (hora12 < 1 || hora12 > 12 || minuto > 59) return undefined
  const hora = (hora12 % 12) + (g.ap.toLowerCase() === 'pm' ? 12 : 0)
  const fuso = g.tz?.trim() || Intl.DateTimeFormat().resolvedOptions().timeZone
  try {
    const hoje = dataNoFuso(agora, fuso)
    const nomeMes = (g.m1 ?? g.m2)?.toLowerCase()
    if (nomeMes) {
      const mes = MESES.indexOf(nomeMes)
      const dia = Number(g.d1 ?? g.d2)
      if (mes < 0 || dia < 1 || dia > 31) return undefined
      for (const ano of [hoje.ano, hoje.ano + 1]) {
        const instante = instanteNoFuso(ano, mes, dia, hora, minuto, fuso)
        if (instante > agora) return instante
      }
      return undefined
    }
    const candidato = instanteNoFuso(hoje.ano, hoje.mes, hoje.dia, hora, minuto, fuso)
    return candidato > agora ? candidato : instanteNoFuso(hoje.ano, hoje.mes, hoje.dia + 1, hora, minuto, fuso)
  } catch {
    return undefined // fuso inexistente
  }
}

export type ReinicioDaCota = { instante: Date; origem: 'resetsAt' | 'texto' }

/**
 * Quando a cota volta, segundo a CLI: `resetsAt` estruturado primeiro, depois o texto. Só vale instante no futuro e a
 * no máximo 8 dias; fora disso (ou sem nada reconhecível) devolve `undefined`. Não soma a margem: quem chama soma.
 */
export function reinicioDaCota(fontes: { resetsAt?: number; texto?: string }, agora: Date): ReinicioDaCota | undefined {
  const t = agora.getTime()
  const valido = (ms: number | undefined) => ms !== undefined && Number.isFinite(ms) && ms > t && ms - t <= HORIZONTE_MAXIMO_MS
  if (valido(fontes.resetsAt)) return { instante: new Date(fontes.resetsAt as number), origem: 'resetsAt' }
  const doTexto = fontes.texto ? reinicioDoTexto(fontes.texto, t) : undefined
  if (valido(doTexto)) return { instante: new Date(doTexto as number), origem: 'texto' }
  return undefined
}
