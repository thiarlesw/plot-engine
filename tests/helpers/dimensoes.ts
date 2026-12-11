// Seção `## Dimensões` do parecer de ato, como o papel do revisor de ato pede (src/papeis/revisor-de-ato.ts) e o motor
// confere (conferirDimensoes, livro/parecer-de-ato.ts). `trecho` precisa existir literalmente num capítulo do ato.
export const NOMES_DAS_DIMENSOES = ['creative_quality', 'emergent_potential', 'structure', 'character', 'relationship', 'voice', 'texture']

export function secaoDimensoes(trecho: string, julgamento: 'realized' | 'underdeveloped' = 'realized'): string {
  return ['## Dimensões', '', ...NOMES_DAS_DIMENSOES.flatMap((d) => [`### ${d}`, `${julgamento}. A passagem sustenta a dimensão no recorte.`, `**Trecho:** "${trecho}"`, ''])].join('\n')
}
