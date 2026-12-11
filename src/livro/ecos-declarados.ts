//
// Forma no motor novo: o escritor devolve prosa Markdown pura, então a declaração vem num único bloco de comentário
// HTML no fim da resposta, `<!-- ecos [...] -->`, que o motor tira da prosa antes de gravar o rascunho. A conferência
// é a do Bun (capítulo aceito anterior, trecho literal de pelo menos 20 caracteres, sem repetição), mas o resultado não
// trava nem pede nova tentativa: vai ao auditor como pista, porque refazer o capítulo inteiro por uma citação errada
// custaria a escrita toda (no Bun o escritor só reenviava a entrega). Sem bloco, nada muda.
import { z } from 'zod'

export const USOS_ECO = ['eco', 'evitar', 'nao_se_aplica'] as const
const ecoSchema = z.object({ capitulo: z.string(), trecho: z.string(), uso: z.enum(USOS_ECO) })
export type Eco = z.infer<typeof ecoSchema>

export type EcosDoEscritor = { declarados: Eco[]; problemas: string[] }

const BLOCO = /<!--\s*ecos\b([\s\S]*?)-->/u

/**
 * Tira da resposta do escritor o bloco `<!-- ecos ... -->` (onde quer que esteja) e lê a lista. Sem bloco, devolve o texto
 * intacto e `ecos` indefinido. Bloco ilegível sai da prosa do mesmo jeito e vira problema de formato.
 */
export function separarEcos(texto: string): { prosa: string; ecos?: EcosDoEscritor } {
  const achado = BLOCO.exec(texto)
  if (!achado) return { prosa: texto }
  const prosa = (texto.slice(0, achado.index) + texto.slice(achado.index + achado[0].length)).replace(/\s+$/u, '') + (texto.endsWith('\n') ? '\n' : '')
  let bruto: unknown
  try {
    bruto = JSON.parse(achado[1]!.trim() || '[]')
  } catch {
    return { prosa, ecos: { declarados: [], problemas: ['o bloco de ecos não é JSON válido'] } }
  }
  const lista = z.array(ecoSchema).safeParse(bruto)
  if (!lista.success) return { prosa, ecos: { declarados: [], problemas: ['o bloco de ecos não é uma lista de {capitulo, trecho, uso}'] } }
  return { prosa, ecos: { declarados: lista.data, problemas: [] } }
}

/** Espaços e quebras de linha não contam na comparação do trecho; o resto é literal. */
const compacto = (t: string) => String(t ?? '').replace(/\r\n?/g, '\n').replace(/\s+/g, ' ').trim()
const MIN_TRECHO_ECO = 20

/** Texto do capítulo sem o cabeçalho YAML de planejamento. */
function prosaDoCapitulo(texto: string): string {
  const t = String(texto ?? '').replace(/\r\n?/g, '\n')
  if (!t.startsWith('---\n')) return t
  const fim = t.indexOf('\n---\n', 4)
  return fim === -1 ? t : t.slice(fim + 5)
}

export type AceitoComTexto = { capitulo: string; ordem: number; texto: string }

/**
 * Confere cada eco contra os capítulos aceitos anteriores (`aceitos`, já cortados antes do capítulo): capítulo pelo id
 * (P07) ou `cap-NN`, trecho literal com pelo menos 20 caracteres depois de normalizar espaços, sem repetir. Devolve os
 * problemas, um por eco que falhou, sem parar no primeiro (o Bun parava porque devolvia ao escritor).
 */
export function conferirEcos(ecos: readonly Eco[], aceitos: readonly AceitoComTexto[]): string[] {
  const problemas: string[] = []
  const vistos = new Set<string>()
  ecos.forEach((item, i) => {
    const trecho = compacto(item.trecho)
    if (!item.capitulo.trim()) return void problemas.push(`ecos[${i}] sem capitulo`)
    if (!trecho) return void problemas.push(`ecos[${i}] sem trecho`)
    if (trecho.length < MIN_TRECHO_ECO) return void problemas.push(`ecos[${i}].trecho tem menos de ${MIN_TRECHO_ECO} caracteres`)
    const ref = item.capitulo.trim()
    const m = /^cap-(\d+)$/.exec(ref)
    const cap = aceitos.find((c) => c.capitulo === ref || (m && c.ordem === Number(m[1])))
    if (!cap) return void problemas.push(`ecos[${i}].capitulo ${item.capitulo} não é capítulo aceito anterior a este`)
    const chave = `${cap.capitulo}\u0000${trecho}`
    if (vistos.has(chave)) return void problemas.push(`ecos repete o trecho de ${cap.capitulo}: ${trecho.slice(0, 80)}`)
    vistos.add(chave)
    if (!compacto(prosaDoCapitulo(cap.texto)).includes(trecho)) problemas.push(`ecos[${i}].trecho não está literalmente no capítulo aceito ${cap.capitulo}: "${trecho.slice(0, 80)}"`)
  })
  return problemas
}

/** Seção do pedido do auditor com os ecos declarados e a conferência do motor. Vazia sem declaração. */
export function secaoEcosDeclarados(ecos: EcosDoEscritor | undefined): string {
  if (!ecos || (!ecos.declarados.length && !ecos.problemas.length)) return ''
  const itens = ecos.declarados.map((e) => `- ${e.capitulo} (${e.uso}): "${compacto(e.trecho).slice(0, 200)}"`)
  const conferencia = ecos.problemas.length
    ? `O motor não confirmou:\n${ecos.problemas.map((p) => `- ${p}`).join('\n')}\nConfira se o candidato apoia uma retomada num antecedente que o livro não tem; o que contradiz os capítulos aceitos é achado de continuidade.`
    : 'O motor confirmou cada trecho, literal, num capítulo aceito anterior.'
  return `\n\n# Ecos declarados pelo escritor (pistas, não achados)\n\nRetomadas (eco) e desvios (evitar) que o escritor declarou a partir dos capítulos aceitos.\n${itens.join('\n')}\n\n${conferencia}`
}
