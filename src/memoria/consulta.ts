// Consulta dos ecos: do texto de um trecho do plano sai (nomes em OR) AND (demais termos em OR).
// Funções puras, sem banco. A ordem por raridade e o corte moram em ecos.ts, que consulta o índice (`fts5vocab`).
import { semAcento, stopwordsDe } from './stopwords'

const PALAVRA = /[\p{L}\p{N}]+/gu
/** Palavras de um texto, sem acento e em minúsculas, na ordem em que aparecem (a forma do índice, `remove_diacritics`). */
export const palavrasDe = (texto: string): string[] => semAcento(texto).match(PALAVRA) ?? []

/**
 * Tira do texto do plano o que não é conteúdo da cena: `[autor]`, `[hipótese]` e qualquer `[...]`; rótulos em negrito
 * como `**Authority:**`, `**Guardrails:**`, `**Setup · L-02a:**` ou `**Ordem:**`; IDs de cena, capítulo e promessa (`S01`,
 * `P11`, `L-02a`); etiquetas como `Hayes 2`; e a marcação.
 */
export function limparPlano(texto: string): string {
  return texto
    .replace(/\[[^\]\n]*\]/g, ' ')
    .replace(/\*\*[^*\n]{1,80}:\s*\*\*|\*\*[^*\n]{1,80}\*\*\s*:/g, ' ')
    .replace(/\b\p{Lu}{1,3}-?\d+\p{Ll}?(?![\p{L}\p{N}])/gu, ' ')
    // Etiqueta de ritmo no cabeçalho do capítulo ("Hayes 2"): nome próprio seguido de número de um ou dois dígitos.
    .replace(/\b\p{Lu}\p{Ll}+ \d{1,2}(?![\p{L}\p{N}])/gu, ' ')
    .replace(/[*_`#>|]/g, ' ')
}

/**
 * Palavras que nomeiam os campos do plano e não a cena. Saem da consulta mesmo quando o rótulo perdeu o negrito
 * (`cenasDoPlano` e os blocos por parágrafo as deixam no texto).
 */
const ROTULOS_DO_PLANO = ['authority', 'guardrails', 'question', 'entry', 'exit', 'continuity', 'pending', 'setup', 'payoff', 'ponta', 'solta', 'autoridade', 'pergunta', 'entrada', 'saída']

/** Cabeçalho da seção do cânone que lista os personagens (inglês e português). */
const SECAO_DE_PERSONAGENS = /charact|personag|elenco|\bcast\b|dramatis/i
const ARTIGO = /^(?:the|a|an|o|a|os|as|um|uma)\s+/i

/** Nomes dentro de um trecho em negrito: separados por vírgula, "and", "e", "y", "&" ou "/"; só o que começa em maiúscula. */
function nomesDe(negrito: string): string[] {
  return negrito
    .split(/\s*(?:,|;|&|\/|\band\b|\be\b|\by\b)\s*/iu)
    .map((s) => s.trim().replace(ARTIGO, '').replace(/[.:]+$/, ''))
    .filter((s) => /^\p{Lu}/u.test(s) && palavrasDe(s).join('').length >= 2)
}

/**
 * Nomes dos personagens do `CANON.md`. Regra, escolhida lendo o CANON do livro de ensaio (`## Character sheets`): na
 * seção cujo cabeçalho fala de personagens, vale o trecho em negrito que abre cada linha de tabela (`| **Lior** | ... |`,
 * `| **Alda, Orna, Dário, Tavi** | ... |`) ou cada item de lista (`- **Lior** ...`). Dentro dele, cada nome começa em
 * maiúscula; o que não começa (`The seller, buyer, and the cell`, `others at Ilvera`) é descrição, não nome.
 * Sem seção de personagens, devolve lista vazia, e então não há ecos.
 */
export function entidadesDoCanon(canon: string): string[] {
  const linhas = canon.replace(/\r\n?/g, '\n').split('\n')
  const nomes: string[] = []
  let nivel = 0
  let dentro = false
  for (const linha of linhas) {
    const cab = /^(#{1,6})\s+(.*)$/.exec(linha)
    if (cab) {
      const n = cab[1]!.length
      if (SECAO_DE_PERSONAGENS.test(cab[2]!)) { dentro = true; nivel = n } else if (dentro && n <= nivel) dentro = false
      continue
    }
    if (!dentro) continue
    const m = /^\s*\|\s*\*\*([^*]+)\*\*\s*\|/.exec(linha) ?? /^\s*[-*+]\s+\*\*([^*]+)\*\*/.exec(linha)
    if (m) nomes.push(...nomesDe(m[1]!))
  }
  return [...new Set(nomes)]
}

export type ConsultaDeTermos = {
  /** Nomes do cânone que o plano cita, cada um como lista de palavras; de nome composto, cada parte citada vale sozinha. */
  nomes: string[][]
  /** Demais palavras distintas do plano, na ordem do texto, sem stopwords, sem os nomes e sem número puro. */
  termos: string[]
}

/** Separa, no texto de um trecho do plano, os nomes do cânone e os demais termos. */
export function termosDaConsulta(texto: string, params: { nomes: string[]; idioma?: string }): ConsultaDeTermos {
  const palavras = palavrasDe(limparPlano(texto))
  const stop = new Set([...stopwordsDe(params.idioma), ...ROTULOS_DO_PLANO.map(semAcento)])
  const citados: string[][] = []
  const emNome = new Set<string>()
  const presentes = new Set(palavras)
  const citar = (alvo: string[]) => {
    if (citados.some((c) => c.join(' ') === alvo.join(' '))) return
    citados.push(alvo)
    for (const p of alvo) emNome.add(p)
  }
  for (const nome of params.nomes) {
    const alvo = palavrasDe(nome)
    if (alvo.length === 1) {
      if (presentes.has(alvo[0]!)) citar(alvo)
      continue
    }
    // Nome composto do CANON ("Lior Mendes", "Tomás Leal"): o plano e a prosa chamam pelo prenome ou pelo
    // sobrenome, e a frase inteira quase nunca aparece. Cada parte com 3 letras ou mais, fora das stopwords, vale como
    // nome por si (achado 2 da auditoria contra o Bun, 06/12/2026; o Bun buscava pelo texto do plano, historia.js:379-420).
    for (const parte of alvo) if (parte.length >= 3 && !stop.has(parte) && presentes.has(parte)) citar([parte])
  }
  const termos = [...new Set(palavras.filter((p) => p.length >= 3 && !/^\d+$/.test(p) && !stop.has(p) && !emNome.has(p)))]
  return { nomes: citados, termos }
}

/** Consulta FTS5: `("a" OR "b c") AND ("x" OR "y")`. Nome composto vira frase. Sem nome ou sem termo, `undefined`. */
export function consultaFts(nomes: string[][], termos: string[]): string | undefined {
  if (!nomes.length || !termos.length) return undefined
  const ou = (itens: string[]) => itens.map((t) => `"${t}"`).join(' OR ')
  return `(${ou(nomes.map((n) => n.join(' ')))}) AND (${ou(termos)})`
}

/** Texto do trecho como a consulta o enxerga, para achar trechos repetidos (o MAPA e o CENAS repetem blocos do plano). */
export const chaveDoTrecho = (texto: string): string => palavrasDe(limparPlano(texto)).join(' ')
