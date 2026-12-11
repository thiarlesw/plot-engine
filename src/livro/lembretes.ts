// Função pura: dado o capítulo, a continuidade acumulada e a prosa dos capítulos já aceitos, devolve lembretes
// operacionais (fio parado, personagem ausente). Acréscimo deste porte: `apelidos` da pessoa também contam como citação.
import type { ContinuidadeAcumulada } from './continuidade'

export const LIMIARES_PADRAO = Object.freeze({ fioParado: 4, ausente: 5 })

export type Pessoa = { id: string; nome: string; apelidos?: readonly string[] }
export type Lembrete = { chave: string; texto: string }
type Anterior = { chapterId: string; order: number; text: string }
type Opcoes = {
  limiares?: { fioParado?: number; ausente?: number }
  intentionalKeys?: readonly string[]
}
export type LembretesInput = {
  chapter: { chapterId: string; order: number }
  continuity: Pick<ContinuidadeAcumulada, 'openThreads'>
  anteriores: readonly Anterior[]
  pessoas: readonly Pessoa[]
  options?: Opcoes
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}
function padraoNome(name: string): RegExp {
  return new RegExp(`(?<![\\p{L}\\p{N}])${escapeRegExp(name)}(?![\\p{L}\\p{N}])`, 'iu')
}
function withoutHeader(text: string): string {
  const normalized = text.replace(/\r\n?/g, '\n')
  if (!normalized.startsWith('---\n')) return normalized
  const end = normalized.indexOf('\n---\n', 3)
  if (end >= 0) return normalized.slice(end + 5)
  return normalized.endsWith('\n---') ? '' : normalized
}
function threshold(value: number | undefined, fallback: number): number {
  return value !== undefined && Number.isInteger(value) && value > 0 ? value : fallback
}

export function lembretesDoCapitulo(input: LembretesInput): Lembrete[] {
  const options = input.options ?? {}
  const stoppedAt = threshold(options.limiares?.fioParado, LIMIARES_PADRAO.fioParado)
  const absentAfter = threshold(options.limiares?.ausente, LIMIARES_PADRAO.ausente)
  const intentional = new Set(options.intentionalKeys ?? [])
  const order = input.chapter.order
  const reminders: Lembrete[] = []
  for (const thread of input.continuity.openThreads) {
    if (thread.status !== 'open' && thread.status !== 'advanced') continue
    const marco = thread.lastUpdate ?? thread.origin
    if (!marco || !Number.isInteger(marco.chapterOrder)) continue
    const distance = order - marco.chapterOrder
    if (distance > stoppedAt) {
      reminders.push({
        chave: `fio_parado:${thread.id}`,
        texto: `Fio ${thread.id} sem avanço desde ${marco.chapterId} (${distance} capítulos): ${thread.description ?? ''}.`,
      })
    }
  }
  const prosaAnterior = input.pessoas.length
    ? input.anteriores
        .filter((chapter) => chapter.order < order)
        .map((chapter) => ({ chapterId: chapter.chapterId, order: chapter.order, prosa: withoutHeader(chapter.text) }))
    : []
  for (const person of input.pessoas) {
    const names = [padraoNome(person.nome), ...(person.apelidos ?? []).filter((a) => a.trim()).map(padraoNome)]
    if (person.id.length >= 3 && person.id !== person.nome) names.push(padraoNome(person.id))
    let last: (typeof prosaAnterior)[number] | undefined
    for (const anterior of prosaAnterior) {
      if ((!last || anterior.order > last.order) && names.some((regex) => regex.test(anterior.prosa))) last = anterior
    }
    if (!last) continue
    const lastOrder = last.order
    const missing = prosaAnterior.filter((chapter) => chapter.order > lastOrder).length
    if (missing >= absentAfter) {
      reminders.push({
        chave: `personagem_ausente:${person.id}`,
        texto: `${person.nome} não aparece desde ${last.chapterId} (${missing} capítulos aceitos sem citar o nome).`,
      })
    }
  }
  return reminders.filter((reminder) => !intentional.has(reminder.chave))
}
