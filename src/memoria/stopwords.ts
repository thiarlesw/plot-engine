// Palavras funcionais que não identificam trecho nenhum: ficam fora da consulta dos ecos.
// Lista própria, escrita aqui (não copiada de pacote): artigos, preposições, conjunções, pronomes e verbos auxiliares
// mais frequentes de cada idioma. Compara-se sem acento e em minúsculas (`semAcento`).
// O idioma vem do `language` do livro.json (`en-US`, `pt-BR`); idioma que não é um dos dois usa as duas listas.

export const STOPWORDS_EN = [
  'the', 'and', 'for', 'are', 'but', 'not', 'you', 'all', 'any', 'can', 'had', 'her', 'was', 'one', 'our', 'out', 'has', 'him', 'his', 'how',
  'its', 'who', 'did', 'get', 'may', 'she', 'too', 'use', 'that', 'with', 'have', 'this', 'will', 'your', 'from', 'they', 'know', 'want',
  'been', 'good', 'much', 'some', 'time', 'very', 'when', 'come', 'here', 'just', 'like', 'long', 'make', 'many', 'more', 'only', 'over',
  'such', 'take', 'than', 'them', 'well', 'were', 'what', 'about', 'after', 'again', 'also', 'because', 'before', 'being', 'between',
  'could', 'does', 'doing', 'down', 'each', 'even', 'every', 'first', 'into', 'made', 'most', 'must', 'never', 'other', 'should', 'still',
  'their', 'then', 'there', 'these', 'those', 'through', 'under', 'until', 'upon', 'where', 'whether', 'which', 'while', 'whoever',
  'whom', 'whose', 'would', 'yet', 'another', 'both', 'either', 'neither', 'off', 'once', 'own', 'same', 'say', 'said', 'see', 'seen',
  'now', 'two', 'way', 'back', 'away', 'around', 'against', 'during', 'without', 'within', 'across', 'along', 'among', 'toward',
  'towards', 'something', 'someone', 'anyone', 'everyone', 'nothing', 'anything', 'everything', 'himself', 'herself', 'itself',
  'themselves', 'myself', 'yourself', 'going', 'goes', 'went', 'got', 'put', 'let', 'told', 'tell', 'ask', 'asks', 'asked', 'does',
  'don', 'didn', 'doesn', 'isn', 'wasn', 'can', 'cannot', 'else', 'ever', 'few', 'less', 'least', 'lot', 'maybe', 'might', 'shall',
]

export const STOPWORDS_PT = [
  'que', 'não', 'nao', 'uma', 'com', 'para', 'por', 'mais', 'mas', 'como', 'dos', 'das', 'nos', 'nas', 'seu', 'sua', 'seus', 'suas', 'ele',
  'ela', 'eles', 'elas', 'foi', 'era', 'são', 'sao', 'tem', 'têm', 'tinha', 'ser', 'estar', 'esta', 'está', 'estava', 'esse', 'essa',
  'esses', 'essas', 'este', 'estes', 'estas', 'isso', 'isto', 'aquele', 'aquela', 'aquilo', 'aqui', 'ali', 'lá', 'onde', 'quando', 'quem',
  'qual', 'quais', 'quanto', 'porque', 'pois', 'porém', 'porem', 'ainda', 'também', 'tambem', 'já', 'depois', 'antes', 'sobre', 'sem',
  'entre', 'até', 'ate', 'desde', 'durante', 'contra', 'perante', 'sob', 'após', 'apos', 'ante', 'mesmo', 'mesma', 'outro', 'outra',
  'outros', 'outras', 'todo', 'toda', 'todos', 'todas', 'cada', 'algum', 'alguma', 'alguns', 'algumas', 'nenhum', 'nenhuma', 'muito',
  'muita', 'muitos', 'muitas', 'pouco', 'pouca', 'tudo', 'nada', 'algo', 'alguém', 'alguem', 'ninguém', 'ninguem', 'então', 'entao',
  'assim', 'só', 'apenas', 'nem', 'num', 'numa', 'dum', 'duma', 'pelo', 'pela', 'pelos', 'pelas', 'ao', 'aos', 'dela', 'dele', 'deles',
  'delas', 'nele', 'nela', 'meu', 'minha', 'meus', 'minhas', 'teu', 'tua', 'nosso', 'nossa', 'você', 'voce', 'vocês', 'voces', 'nós',
  'eu', 'tu', 'lhe', 'lhes', 'fazer', 'faz', 'fez', 'ter', 'tinha', 'havia', 'haver', 'ser', 'sido', 'estou', 'estão', 'vai', 'vão',
  'ir', 'pode', 'podia', 'deve', 'dizer', 'disse', 'diz', 'vez', 'sempre', 'nunca', 'agora', 'hoje', 'bem', 'mal', 'dia', 'coisa',
]

/** Minúsculas e sem acento: a forma em que as palavras são comparadas e guardadas no índice (`remove_diacritics`). */
export function semAcento(texto: string): string {
  return texto.normalize('NFD').replace(/\p{M}+/gu, '').toLowerCase()
}

/** Stopwords do idioma do livro (`en-US`, `pt-BR`, ...), sem acento. Idioma desconhecido usa as duas listas. */
export function stopwordsDe(idioma?: string): Set<string> {
  const base = (idioma ?? '').toLowerCase().split(/[-_]/)[0]
  const listas = base === 'en' ? [STOPWORDS_EN] : base === 'pt' ? [STOPWORDS_PT] : [STOPWORDS_EN, STOPWORDS_PT]
  return new Set(listas.flat().map(semAcento))
}
