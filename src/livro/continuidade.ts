// Portada só a lógica pura que este fluxo usa: fatos, fios e compromissos acumulados em
// ordem de capítulo, a validação das transições e a projeção que entra no dossiê.
//
// Fora do portado, de propósito: "legado" (`semProveniencia`, `warnings` de reabertura legada), recibo antigo,
// proveniência com posição da citação (`matchStart`/`matchEnd`). As revelações (`sabem`, quem sabe o quê e desde quando)
// foram portadas em 06/12/2026: o livro depende delas. `kind` e `motivo` dos fatos também, do Bun
// A citação é conferida no capítulo auditado (livro/validacao.ts); aqui só se guarda o texto dela.
import type { Parecer } from './parecer'

export type DeltaDeContinuidade = Parecer['continuity']
export type Compromisso = NonNullable<DeltaDeContinuidade['commitments']>[number]

/** `registradoPor`: quem escreveu o delta gravado no aceite (registrador da memória ou, se ele falhou, auditor); opcional. */
export type CapituloAceito = { chapterId: string; order: number; continuity: DeltaDeContinuidade; registradoPor?: 'registrador' | 'auditor' }

type Origem = { chapterId: string; chapterOrder: number; quote: string }
export type Saber = { quem: string[]; desde: string; quote: string }
export type FatoAcumulado = { id: string; status: string; statement: string; kind?: string; motivo?: string; origin: Origem; lastUpdate: Origem; sabem?: Saber[] }
export type FioAcumulado = { id: string; status: string; description: string; origin: Origem; lastUpdate: Origem }
export type CompromissoAcumulado = Compromisso & { chapterId: string }

export type ContinuidadeAcumulada = {
  throughChapterOrder: number
  facts: FatoAcumulado[]
  openThreads: FioAcumulado[]
  closedThreads: FioAcumulado[]
  commitments: CompromissoAcumulado[]
}

function ordenados(capitulos: readonly CapituloAceito[], antes = Infinity): CapituloAceito[] {
  return capitulos.filter((c) => c.order < antes).sort((a, b) => a.order - b.order)
}

/**
 * Confere as transições do delta contra o que já foi acumulado: fato `superseded` precisa existir; fio novo entra
 * como `open`; fio existente não volta a `open`; fio fechado não avança; sem ID repetido no delta.
 * Devolve o motivo do erro, ou `undefined` se o delta é válido.
 */
export function validarTransicoes(delta: DeltaDeContinuidade, acumulada: Pick<ContinuidadeAcumulada, 'facts' | 'openThreads' | 'closedThreads'>): string | undefined {
  const fatos = new Set(acumulada.facts.map((f) => f.id))
  const fios = new Map([...acumulada.openThreads, ...acumulada.closedThreads].map((f) => [f.id, f]))
  for (const fato of delta.facts) {
    if (fato.status === 'superseded' && !fatos.has(fato.id)) return `Fato superseded com ID desconhecido: ${fato.id}`
  }
  // Revelação só de fato ativo: acumulado e não substituído neste delta, ou novo e ativo no próprio capítulo.
  const ativosNoDelta = new Set(delta.facts.filter((f) => f.status === 'active').map((f) => f.id))
  const substituidosNoDelta = new Set(delta.facts.filter((f) => f.status === 'superseded').map((f) => f.id))
  for (const revelacao of delta.revelacoes ?? []) {
    const ativo = ativosNoDelta.has(revelacao.factId) || (fatos.has(revelacao.factId) && !substituidosNoDelta.has(revelacao.factId))
    if (!ativo) return `Revelação de fato desconhecido ou não ativo: ${revelacao.factId}`
  }
  const vistos = new Set<string>()
  for (const fio of delta.openThreads) {
    if (vistos.has(fio.id)) return `Fio duplicado no mesmo delta: ${fio.id}`
    vistos.add(fio.id)
    const anterior = fios.get(fio.id)
    if (!anterior && fio.status !== 'open') return `Fio com ID desconhecido para transição: ${fio.id}`
    if (anterior && fio.status === 'open') return `Fio já existente não pode reutilizar status 'open': ${fio.id}`
    if (anterior?.status === 'closed' && fio.status === 'advanced') return `Fio já fechado não pode avançar (closed->advanced): ${fio.id}`
  }
  return undefined
}

/** Acumula os capítulos aceitos, em ordem de capítulo, sem mutar a entrada. `antes` exclui o capítulo dessa ordem em diante. */
export function acumularContinuidade(capitulos: readonly CapituloAceito[], opcoes: { antesDaOrdem?: number } = {}): ContinuidadeAcumulada {
  const fatos = new Map<string, FatoAcumulado>()
  const fios = new Map<string, FioAcumulado>()
  const compromissos = new Map<string, CompromissoAcumulado>()
  let ate = 0

  for (const capitulo of ordenados(capitulos, opcoes.antesDaOrdem)) {
    ate = capitulo.order
    const delta = capitulo.continuity
    const parcial = { facts: [...fatos.values()], openThreads: [...fios.values()].filter((f) => f.status !== 'closed'), closedThreads: [...fios.values()].filter((f) => f.status === 'closed') }
    const erro = validarTransicoes(delta, parcial)
    if (erro) throw new Error(`Falha de continuidade no capítulo ${capitulo.chapterId}: ${erro}`)
    const origem = (quote: string): Origem => ({ chapterId: capitulo.chapterId, chapterOrder: capitulo.order, quote })

    for (const fato of delta.facts) {
      if (fato.status === 'active') {
        const o = origem(fato.quote)
        fatos.set(fato.id, {
          id: fato.id,
          status: fato.status,
          statement: fato.statement,
          ...(fato.kind ? { kind: fato.kind } : {}),
          ...(fato.motivo ? { motivo: fato.motivo } : {}),
          origin: o,
          lastUpdate: o,
        })
      } else {
        const anterior = fatos.get(fato.id)!
        fatos.set(fato.id, { ...anterior, status: 'superseded', lastUpdate: origem(fato.quote) })
      }
    }
    for (const revelacao of delta.revelacoes ?? []) {
      const fato = fatos.get(revelacao.factId)
      if (fato?.status === 'active') {
        fatos.set(fato.id, { ...fato, sabem: [...(fato.sabem ?? []), { quem: [...revelacao.quem], desde: capitulo.chapterId, quote: revelacao.quote }] })
      }
    }
    for (const fio of delta.openThreads) {
      const o = origem(fio.evidence)
      if (fio.status === 'open') fios.set(fio.id, { id: fio.id, status: fio.status, description: fio.description, origin: o, lastUpdate: o })
      else fios.set(fio.id, { ...fios.get(fio.id)!, status: fio.status, lastUpdate: o })
    }
    for (const compromisso of delta.commitments ?? []) compromissos.set(compromisso.id, { ...compromisso, chapterId: capitulo.chapterId })
  }

  const abertos: FioAcumulado[] = []
  const fechados: FioAcumulado[] = []
  for (const fio of fios.values()) (fio.status === 'closed' ? fechados : abertos).push(fio)
  return {
    throughChapterOrder: ate,
    facts: [...fatos.values()].filter((f) => f.status === 'active'),
    openThreads: abertos,
    closedThreads: fechados,
    commitments: [...compromissos.values()],
  }
}

export type ProjecaoDeContinuidade = ReturnType<typeof projetarContinuidade>

/** Formatação Markdown compacta da continuidade projetada: 100% dos fatos/fios/compromissos/resumos sem sintaxe JSON repetida. */
export function formatarContinuidadeCompacta(projecao: ProjecaoDeContinuidade): string {
  const blocos: string[] = []
  if (projecao.summaries.length) {
    blocos.push(['## Resumos', ...projecao.summaries.map((s) => `- ${s.chapterId}: ${s.summary}`)].join('\n'))
  }
  if (projecao.facts.length) {
    const linhas = projecao.facts.map((f) => {
      const atual = f.updatedIn ? `, atual: ${f.updatedIn}` : ''
      const sabem = f.sabem?.length ? ` [sabem: ${f.sabem.map((s) => `${s.quem.join(', ')} (${s.desde})`).join('; ')}]` : ''
      return `- ${f.id} (${f.chapterId}${atual})${sabem}: ${f.statement}`
    })
    blocos.push(['## Fatos ativos', ...linhas].join('\n'))
  }
  if (projecao.openThreads.length) {
    const linhas = projecao.openThreads.map((t) => {
      const atual = t.updatedIn ? `, atual: ${t.updatedIn}` : ''
      return `- ${t.id} [${t.status}, ${t.openedIn}${atual}]: ${t.description}`
    })
    blocos.push(['## Fios abertos', ...linhas].join('\n'))
  }
  if (projecao.commitments.length) {
    const linhas = projecao.commitments.map(
      (c) => `- ${c.id} (${c.chapterId}, ${c.status}): ${c.quem} — ${c.oque}; quando: ${c.quando}; onde: ${c.onde}`,
    )
    blocos.push(['## Compromissos pendentes', ...linhas].join('\n'))
  }
  return blocos.length ? blocos.join('\n\n') : '(sem continuidade registrada)'
}

/**
 * O que entra no dossiê do capítulo seguinte: fatos ativos, fios abertos ou avançados, compromissos pendentes
 * (`open` ou `moved`) e o resumo de cada capítulo aceito. Sem proveniência além do capítulo de origem.
 */
export function projetarContinuidade(capitulos: readonly CapituloAceito[], antesDaOrdem: number) {
  const aceitos = ordenados(capitulos, antesDaOrdem)
  const acumulada = acumularContinuidade(aceitos)
  const atualizadoEm = (item: FatoAcumulado | FioAcumulado) =>
    item.lastUpdate.chapterId !== item.origin.chapterId ? { updatedIn: item.lastUpdate.chapterId } : {}
  return {
    throughChapterOrder: acumulada.throughChapterOrder,
    summaries: aceitos.map((c) => ({ chapterId: c.chapterId, summary: c.continuity.summary })),
    facts: acumulada.facts.map((f) => ({
      id: f.id,
      statement: f.statement,
      chapterId: f.origin.chapterId,
      ...atualizadoEm(f),
      ...(f.sabem?.length ? { sabem: f.sabem.map((s) => ({ quem: s.quem, desde: s.desde })) } : {}),
    })),
    openThreads: acumulada.openThreads.map((f) => ({ id: f.id, status: f.status, description: f.description, openedIn: f.origin.chapterId, ...atualizadoEm(f) })),
    commitments: acumulada.commitments.filter((c) => c.status === 'open' || c.status === 'moved'),
  }
}
