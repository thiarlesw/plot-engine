// Triagem do revisor por apontamento (07/12/2026, decisão do autor). No livro real (livro de ensaio, 10 capítulos), o revisor
// gastou 36 chamadas de Opus, muitas para trocar um sinal de pontuação ou um pronome. O Bun não tinha equivalente: o
//
// Vai para o revisor leve (`revisor-leve`, em Opus medium e com as instruções do revisor) o apontamento pequeno, com trecho citado e
// troca clara: pontuação ou base formal, pronome ou antecedente, marca de quem fala, palavra repetida, ou instrução curta
// com a troca explícita. Fica no Opus médio/alto (`revisor` / `revisor-forte`) o resto: voz, ritmo, cena, frase nova, figura, molde, instrução longa ou com
// alternativas, achado sem citação do candidato e o `unresolved` (já falhou uma vez).
//
// Um ciclo com os dois tipos vai inteiro para o Opus: uma chamada só, sem duas listas de edições sobre o mesmo texto
// (âncoras que se cruzam, duas tentativas para coordenar). A nota do autor é texto livre e também vai para o Opus. A
// segunda tentativa do mesmo ciclo, quando a primeira deixou IDs pendentes, sobe para o Opus.
import type { Achado } from './parecer'
import type { Papel } from './chamada'

const CATEGORIAS_DO_OPUS = new Set(['voice', 'pacing', 'plan', 'scope', 'continuity', 'recitacao', 'deriva_registro', 'tique_ficha'])

/** Sinais de que o conserto pede julgamento de prosa: ficam no Opus. */
const GRANDE =
  /\bvoz\b|\bguia\b|ritmo|cadência|\bcenas?\b|reescrev|frase nova|nova frase|acrescent|desenvolv|expand|tríade|anáfora|figura|molde|fecho|outra saída|\bplano\b/i

/** Tipos de correção pequena. */
const PEQUENA =
  /pontua|vírgula|dois-pontos|ponto e vírgula|ponto-e-vírgula|travess|base formal|pronome|antecedente|quem fala|marca de fala|atribuição da fala|repetid|repetição da palavra|regência|concordância|crase|grafia|ortografia/i

/** Troca explícita: verbo de troca seguido de um trecho entre aspas. */
const TROCA_EXPLICITA = /\b(troque|substitua|tire|corte|mude|apague)\b[^.]*["'“‘]/i

const LIMITE_DA_INSTRUCAO = 400
const LIMITE_DA_TROCA_CURTA = 200

export function ehCorrecaoPequena(achado: Achado): boolean {
  if (achado.evidence.kind !== 'candidate' || achado.basis === 'unresolved') return false
  if (achado.category && CATEGORIAS_DO_OPUS.has(achado.category)) return false
  const instrucao = achado.instruction.trim()
  if (!instrucao || instrucao.length > LIMITE_DA_INSTRUCAO) return false
  const texto = `${achado.issue}\n${instrucao}`
  if (GRANDE.test(texto)) return false
  return PEQUENA.test(texto) || (instrucao.length <= LIMITE_DA_TROCA_CURTA && TROCA_EXPLICITA.test(instrucao))
}

/**
 * Papel do revisor para a tentativa (toda edição de prosa em Opus — M8):
 * - Opus high (`revisor-forte`) para tentativa 2+, regressões ou achados `unresolved` (alta precisão para não repetir erro);
 * - Opus medium (`revisor-leve`) quando tentativa 1, sem nota, sem regressão/unresolved e todos pequenos;
 * - Opus medium (`revisor`) para os demais achados iniciais ou nota do autor.
 */
export function papelDoRevisor(
  achados: readonly Achado[],
  nota: string | undefined,
  tentativa: number,
): Extract<Papel, 'revisor' | 'revisor-leve' | 'revisor-forte'> {
  if (tentativa > 1 || achados.some((a) => a.basis === 'regression' || a.basis === 'unresolved')) {
    return 'revisor-forte'
  }
  return !nota && achados.length > 0 && achados.every(ehCorrecaoPequena) ? 'revisor-leve' : 'revisor'
}
