// Forma do parecer do auditor, alinhada à seção "Entrega obrigatória" do prompt do papel
// (papeis/auditor.ts, auditor-factual.ts, auditor-voz.ts). A conferência literária (citações no texto,
// trechos alterados, transições de continuidade, sceneCoverage e resolutions) é de livro/validacao.ts.
import { z } from 'zod'

/** Natureza do fato, como no Bun (agents/autonovel-auditor.md:283-295). */
export const KINDS_DE_FATO = ['mundo', 'personagem', 'saber', 'promessa', 'fala', 'gesto', 'imagem', 'objeto', 'tempo', 'sentimento'] as const

const evidencia = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('candidate'),
    quote: z.string().min(1),
    criterion: z.union([z.string(), z.object({ quote: z.string() }), z.null()]).optional(),
  }),
  z.object({
    kind: z.literal('plan_omission'),
    requirement: z.object({ sourceId: z.string(), quote: z.string() }),
    coverage: z.literal('full_candidate'),
  }),
  z.object({ kind: z.literal('authority_conflict'), sources: z.array(z.string()).length(2) }),
  z.object({ kind: z.literal('scope') }),
])

export const achadoSchema = z.object({
  id: z.string().min(1),
  severity: z.enum(['required', 'optional']),
  basis: z.enum(['initial', 'unresolved', 'regression', 'critical_existing']),
  category: z.string().optional(),
  evidence: evidencia,
  comparison: z.array(z.object({ quote: z.string() })).optional(),
  reason: z.string().optional(),
  issue: z.string().min(1),
  instruction: z.string().min(1),
})

export const continuidadeSchema = z.object({
  summary: z.string(),
  // com eles o dossiê monta repertório e linha do tempo (livro/paginas.ts).
  facts: z.array(
    z.object({
      id: z.string(),
      statement: z.string(),
      status: z.enum(['active', 'superseded']),
      quote: z.string(),
      kind: z.enum(KINDS_DE_FATO).optional(),
      motivo: z.string().optional(),
      // Fato que o texto estabelece e o CANON não traz (registrador da memória, 07/12/2026): vai também para fatos-novos.md.
      foraDoCanon: z.boolean().optional(),
    }),
  ),
  openThreads: z.array(
    z.object({ id: z.string(), description: z.string(), status: z.enum(['open', 'advanced', 'closed']), evidence: z.string() }),
  ),
  commitments: z
    .array(
      z.object({
        id: z.string(),
        quem: z.string(),
        oque: z.string(),
        quando: z.string(),
        onde: z.string(),
        quote: z.string(),
        status: z.enum(['open', 'kept', 'moved', 'broken']),
      }),
    )
    .optional(),
  // Quem fica sabendo, neste capítulo, de um fato já registrado (ou novo do próprio capítulo). Porte do Bun.
  revelacoes: z.array(z.object({ factId: z.string(), quem: z.array(z.string().min(1)).min(1), quote: z.string() })).optional(),
})

export const CONTINUIDADE_VAZIA: z.infer<typeof continuidadeSchema> = { summary: '', facts: [], openThreads: [] }

const resolucaoSchema = z.object({ findingId: z.string(), status: z.enum(['resolved', 'unresolved']) })
const spanCheckSchema = z.object({ spanId: z.string(), status: z.enum(['ok', 'finding']), findingId: z.string().optional() })

export const parecerSchema = z.object({
  chapterId: z.string().min(1),
  verdict: z.enum(['pass', 'revise', 'blocked']),
  findings: z.array(achadoSchema),
  resolutions: z.array(resolucaoSchema),
  // Só existe quando o livro declara cenas; sem elas o auditor cobre o plano do capítulo como um todo.
  sceneCoverage: z.array(z.object({ id: z.string(), covered: z.boolean() })).optional(),
  continuity: continuidadeSchema,
  // Só na reauditoria com trechos alterados (prompt do papel; pedido em livro/pedidos.ts).
  changedSpanChecks: z.array(spanCheckSchema).optional(),
})

export const parecerFactualSchema = z.object({
  chapterId: z.string().min(1),
  verdict: z.enum(['pass', 'revise', 'blocked']),
  findings: z.array(achadoSchema),
  resolutions: z.array(resolucaoSchema),
  sceneCoverage: z.array(z.object({ id: z.string(), covered: z.boolean() })).optional(),
  continuity: continuidadeSchema.optional().default(CONTINUIDADE_VAZIA),
  changedSpanChecks: z.array(spanCheckSchema).optional(),
})

export const parecerVozSchema = z.object({
  chapterId: z.string().min(1),
  verdict: z.enum(['pass', 'revise', 'blocked']),
  findings: z.array(achadoSchema),
  resolutions: z.array(resolucaoSchema),
  changedSpanChecks: z.array(spanCheckSchema).optional(),
})

export type Parecer = z.infer<typeof parecerSchema>
export type ParecerFactual = z.infer<typeof parecerFactualSchema>
export type ParecerVoz = z.infer<typeof parecerVozSchema>
export type Achado = z.infer<typeof achadoSchema>

function prefixarId(id: string, prefixo: 'F-' | 'V-'): string {
  return id.startsWith('F-') || id.startsWith('V-') ? id : `${prefixo}${id}`
}

/** Garante o prefixo `F-` ou `V-` nos IDs de findings, resolutions e changedSpanChecks do especialista. */
export function normalizarPrefixoAchados<T extends Pick<Parecer, 'findings' | 'resolutions' | 'changedSpanChecks'>>(
  parecer: T,
  prefixo: 'F-' | 'V-',
): T {
  return {
    ...parecer,
    findings: parecer.findings.map((f) => ({ ...f, id: prefixarId(f.id, prefixo) })),
    resolutions: parecer.resolutions.map((r) => ({ ...r, findingId: prefixarId(r.findingId, prefixo) })),
    ...(parecer.changedSpanChecks
      ? {
          changedSpanChecks: parecer.changedSpanChecks.map((c) => ({
            ...c,
            ...(c.findingId ? { findingId: prefixarId(c.findingId, prefixo) } : {}),
          })),
        }
      : {}),
  }
}

/** Categorias prioritárias de voz que nunca são cortadas pelo teto de `limitarAchadosVoz`. */
export const CATEGORIAS_VOZ_SEM_TETO = new Set(['recitacao', 'deriva_registro', 'tique_ficha'])
/** Valores permitidos em `category` no parecer do Auditor de Voz. */
export const CATEGORIAS_VOZ_PERMITIDAS = new Set(['recitacao', 'deriva_registro', 'tique_ficha', 'voice', 'pacing', 'scope'])

function ehSemTetoDeVoz(achado: Achado): boolean {
  return achado.category !== undefined && CATEGORIAS_VOZ_SEM_TETO.has(achado.category)
}

/** Aplica teto rígido ao parecer de voz (máx. 6 required e 2 optional), priorizando `unresolved` e mantendo sempre `recitacao`, `deriva_registro` e `tique_ficha`. */
export function limitarAchadosVoz(parecer: ParecerVoz, maxRequired = 6, maxOptional = 2): ParecerVoz {
  const reqIndices: number[] = []
  const optIndices: number[] = []
  for (const [i, f] of parecer.findings.entries()) {
    if (f.severity === 'required') reqIndices.push(i)
    else optIndices.push(i)
  }
  const ordenar = (a: number, b: number) => {
    const fa = parecer.findings[a]!
    const fb = parecer.findings[b]!
    const au = fa.basis === 'unresolved' ? 0 : 1
    const bu = fb.basis === 'unresolved' ? 0 : 1
    if (au !== bu) return au - bu
    const ap = ehSemTetoDeVoz(fa) ? 0 : 1
    const bp = ehSemTetoDeVoz(fb) ? 0 : 1
    return ap !== bp ? ap - bp : a - b
  }
  reqIndices.sort(ordenar)
  optIndices.sort(ordenar)

  const mantidosIndices = new Set<number>([
    ...reqIndices.filter((idx, pos) => pos < maxRequired || ehSemTetoDeVoz(parecer.findings[idx]!)),
    ...optIndices.filter((idx, pos) => pos < maxOptional || ehSemTetoDeVoz(parecer.findings[idx]!)),
  ])
  if (mantidosIndices.size === parecer.findings.length) return parecer

  const removidosIds = new Set<string>()
  const findings = parecer.findings.filter((f, i) => {
    if (mantidosIndices.has(i)) return true
    removidosIds.add(f.id)
    return false
  })
  const changedSpanChecks = parecer.changedSpanChecks?.map((c) =>
    c.findingId && removidosIds.has(c.findingId) ? { spanId: c.spanId, status: 'ok' as const } : c,
  )
  const verdict: ParecerVoz['verdict'] =
    parecer.verdict === 'blocked'
      ? 'blocked'
      : findings.some((f) => f.severity === 'required')
        ? 'revise'
        : 'pass'

  return {
    ...parecer,
    verdict,
    findings,
    ...(changedSpanChecks ? { changedSpanChecks } : {}),
  }
}

/**
 * Funde os pareceres dos dois especialistas (`F-` factual e `V-` voz) no contrato único `Parecer`:
 * o veredito final é `blocked` se algum bloqueou, `revise` se houver qualquer `required`, ou `pass`.
 */
export function fundirPareceres(factualBruto: ParecerFactual, vozBruto: ParecerVoz): Parecer {
  const factual = normalizarPrefixoAchados(factualBruto, 'F-')
  const voz = limitarAchadosVoz(normalizarPrefixoAchados(vozBruto, 'V-'))
  const findings = [...factual.findings, ...voz.findings]
  const resolutions = [...factual.resolutions, ...voz.resolutions]

  const spansPorId = new Map<string, { spanId: string; status: 'ok' | 'finding'; findingId?: string }>()
  for (const item of [...(factual.changedSpanChecks ?? []), ...(voz.changedSpanChecks ?? [])]) {
    const atual = spansPorId.get(item.spanId)
    if (!atual || (atual.status === 'ok' && item.status === 'finding')) {
      spansPorId.set(item.spanId, item)
    }
  }

  const verdict: Parecer['verdict'] =
    factual.verdict === 'blocked' || voz.verdict === 'blocked'
      ? 'blocked'
      : findings.some((f) => f.severity === 'required')
        ? 'revise'
        : 'pass'

  return {
    chapterId: factual.chapterId || voz.chapterId,
    verdict,
    findings,
    resolutions,
    ...(factual.sceneCoverage !== undefined ? { sceneCoverage: factual.sceneCoverage } : {}),
    continuity: factual.continuity ?? CONTINUIDADE_VAZIA,
    ...(spansPorId.size ? { changedSpanChecks: [...spansPorId.values()] } : {}),
  }
}

/** Trecho que ancora o achado, para mostrar ao autor. */
export function trechoDoAchado(achado: Achado): string {
  const e = achado.evidence
  if (e.kind === 'candidate') return e.quote
  if (e.kind === 'plan_omission') return e.requirement.quote
  if (e.kind === 'authority_conflict') return e.sources.join(' × ')
  return 'bloqueio de escopo'
}
