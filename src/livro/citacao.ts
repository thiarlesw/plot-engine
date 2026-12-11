// Portado só o que o workflow usa. Fora do portado: o ramo de frontmatter YAML do `uniqueOccurrence`
// (o capítulo do motor novo não tem frontmatter).
//
// Regra: a citação do auditor precisa estar no texto alvo e ser única. Se a busca exata falha, tenta de novo
// depois de igualar aspas curvas, travessões e espaços repetidos: o auditor costuma normalizar a tipografia
// ao copiar. Por isso "literal" aqui tem essa tolerância, e `matchedQuote` devolve o trecho como está no texto.

export type CitationLocation =
  | { ok: true; matchStart: number; matchEnd: number; matchedQuote: string; startLine?: number; endLine?: number }
  | { ok: false; error: string; ambiguous?: boolean }

function normalizar(valor: string): string {
  return valor.replace(/\r\n?/g, '\n')
}

function limpar(valor: string): string {
  return valor
    .replace(/[“”«»]/g, '"')
    .replace(/[‘’]/g, "'")
    .replace(/[—–]/g, '-')
    .replace(/[ \t]+/g, ' ')
}

function ocorrencia(palheiro: string, agulha: string): { idx: number; ambiguous: boolean } {
  const idx = palheiro.indexOf(agulha)
  if (idx < 0) return { idx, ambiguous: false }
  return { idx, ambiguous: palheiro.indexOf(agulha, idx + 1) >= 0 }
}

export function findCitation(texto: unknown, citacao: unknown, opcoes: { lineNumbers?: boolean } = {}): CitationLocation {
  if (typeof citacao !== 'string' || !citacao) return { ok: false, error: 'Citação vazia ou inválida' }
  const inteiro = normalizar(typeof texto === 'string' ? texto : '')
  const citacaoOriginal = normalizar(citacao)
  let palheiro = inteiro
  let agulha = citacaoOriginal
  let achada = ocorrencia(palheiro, agulha)
  if (achada.idx < 0) {
    palheiro = limpar(inteiro)
    agulha = limpar(citacaoOriginal)
    achada = ocorrencia(palheiro, agulha)
  }
  if (achada.idx < 0) return { ok: false, error: 'Citação não localizada no texto alvo' }
  if (achada.ambiguous) return { ok: false, ambiguous: true, error: 'Citação ambígua: múltiplas ocorrências encontradas' }
  let matchStart = achada.idx
  let matchEnd = matchStart + agulha.length
  if (palheiro !== inteiro) {
    // `limpar` encolheu sequências de espaços; devolve as posições ao texto original.
    let excesso = 0
    for (const trecho of inteiro.matchAll(/[ \t]{2,}/g)) {
      const posicao = trecho.index - excesso
      if (posicao >= achada.idx + agulha.length) break
      const extra = trecho[0].length - 1
      if (posicao < achada.idx) matchStart += extra
      matchEnd += extra
      excesso += extra
    }
  }
  const resultado: CitationLocation = { ok: true, matchStart, matchEnd, matchedQuote: inteiro.slice(matchStart, matchEnd) }
  if (opcoes.lineNumbers) {
    resultado.startLine = 1
    resultado.endLine = 1
    for (let i = inteiro.indexOf('\n'); i >= 0 && i < matchEnd - 1; i = inteiro.indexOf('\n', i + 1)) {
      if (i < matchStart) resultado.startLine++
      resultado.endLine++
    }
  }
  return resultado
}
