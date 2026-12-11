// (plot/servidor-mcp.js:575); aqui vão no pedido do escritor, da intimidade, do auditor e do revisor. Idioma sem arquivo no Bun não recebe exemplos.

type Secao = 'fala' | 'escrita' | 'leitura' | 'intimidade'

const EXEMPLOS: Record<string, Record<Secao, string>> = {
  'pt-BR': {
    fala: `— Você deixou aberto?

Lia tirou a chave do bolso e pousou na mesa.

— Deixei.`,
    escrita: `- Subtexto sem rótulo. Em vez de resumir a irritação, quando for a ação que importa na cena: “Dobrei de novo o recibo que ela tinha deixado em cima da mesa. Não coube no bolso.”
- Intenção do plano: ele quer que a visita fique, mas não se dispõe a pedir. Na cena, o pedido pode sair como uma oferta: “— Quer que eu ponha mais água no café?”
- Emoção nomeada: “Fiquei com vergonha e pedi outro guardanapo, mesmo sem precisar.” A vergonha entra direto porque orienta a escolha.`,
    leitura: `- Calque possível: “Ele tomou lugar ao lado dela.” Se o gesto é banal e o registro é coloquial, “Sentou do lado dela” pode corresponder melhor à voz. A diferença precisa aparecer no contexto, não numa lista de expressões proibidas.
- Uma transição recorrente como “Então” ou “Naquele momento” não é um achado isoladamente. Procure o ponto em que a repetição começa a anunciar viradas em vez de deixá-las acontecer.
- Medida sem origem na cena: “Ficou em silêncio por exatamente quarenta e dois segundos.” O tempo exato só funciona se o ponto de vista puder sabê-lo e se a medida fizer trabalho dramático.`,
    intimidade: `- O registro pode ir de “nuca”, “virilha” e “quadril” a escolhas coloquiais mais diretas, conforme a voz do livro. “Membro viril” e “néctar” ilustram o risco de floreio. O vocabulário da autoridade do livro vem antes da lista de amostras.
- Em vez de trocar um termo repetido por um sinônimo decorativo, mude o foco para o que o narrador percebe ou para o que o parceiro faz. Uma fala como “— Mais devagar” pode mexer no ritmo da ação sem explicar a mudança.`,
  },
  'en-US': {
    fala: `“Did you leave it open?”

Lia took the key out of her pocket and set it on the table.

“I did.”`,
    escrita: `- Subtexto sem rótulo. Quando interessa o que a personagem faz com a notícia: “I folded the grocery receipt until it went soft at the crease.”
- Intenção do plano: a visita vai embora, e a personagem quer ganhar tempo sem pedir que fique. A fala pode servir ao plano sem traduzir sua formulação: “You want coffee for the road?”
- Emoção nomeada: “I was embarrassed, so I asked for another napkin even though I hadn’t used the first one.”`,
    leitura: `- Calque possível: “I stayed with shame.” Para constrangimento imediato, compare com “I was embarrassed.” A segunda frase também mostra que nomear o sentimento pode ser a escolha mais natural.
- “At that moment” e “I could see that” podem caber na voz. Procure a perda concreta de ritmo ou de contraste quando um marcador faz o mesmo serviço várias vezes.
- Medida sem origem na cena: “She didn’t speak for exactly forty-two seconds.” A frase precisa justificar como o narrador conhecia a duração e por que a precisão importa ali.`,
    intimidade: `- Uma personagem pode escolher “hips”, “the back of his neck” ou uma palavra mais direta quando o registro pede. “His manhood” ilustra um floreio que muda a voz. O vocabulário da autoridade do livro vem antes da lista de amostras.
- Uma fala curta como “Slower” pode mudar o gesto e deixar a reação para a cena. Se um termo começa a repetir, mude o foco do narrador, não o nome da mesma parte por obrigação.`,
  },
}

// Mesma seleção do Bun (exemplos-prosa.js:5-13): writing → escrita, intimacy → intimidade, auditing → auditoria,
// revising → revisao. Achado 8 da auditoria contra o Bun (06/12/2026): a seção "leitura" não ia a ninguém.
const SECOES_POR_ETAPA = {
  escrita: ['fala', 'escrita'],
  intimidade: ['fala', 'escrita', 'intimidade'],
  auditoria: ['fala', 'leitura'],
  revisao: ['fala', 'escrita'],
} as const satisfies Record<string, readonly Secao[]>

const CABECALHOS_DOSSIE = [
  '# Capítulo',
  '# VOZ',
  '# Exemplos de referência da voz',
  '# Referências de revisão',
  '# CANON',
  '# Planejamento do livro: ',
  '# Plano: ',
  '# Batidas do capítulo: ',
  '# CONTINUIDADE aceita até o capítulo anterior',
  '# Memória da história preparada para este capítulo',
  '# Lembretes (operacionais',
  '# Ecos de capítulos anteriores',
  '# Carta do livro até aqui',
  '# Final do capítulo anterior',
  '# Final do último capítulo aceito',
  '# Próximo capítulo planejado',
]

function temSecaoVoz(dossie: string): boolean {
  const linhas = dossie.split(/\r?\n/)
  let dentroDeVoz = false
  for (let i = 0; i < linhas.length; i++) {
    const linha = linhas[i]!
    const emFronteira = i === 0 || linhas[i - 1] === ''
    if (emFronteira && CABECALHOS_DOSSIE.some((c) => (c.endsWith(' ') ? linha.startsWith(c) : c === '# Lembretes (operacionais' ? linha.startsWith(c) : linha === c))) {
      if (linha === '# VOZ') {
        dentroDeVoz = true
        continue
      }
      if (dentroDeVoz) return false
    }
    if (dentroDeVoz && linha.trim() !== '') return true
  }
  return false
}

/** Seção do pedido com os exemplos do idioma do dossiê (linha "Idioma do livro" de montarDossie). Vazia sem exemplos ou quando o dossiê traz `# VOZ` na escrita/revisão. */
export function secaoExemplosProsa(dossie: string, etapa: keyof typeof SECOES_POR_ETAPA): string {
  if ((etapa === 'escrita' || etapa === 'revisao') && temSecaoVoz(dossie)) return ''
  const idioma = /^Idioma do livro: (\S+)$/m.exec(dossie)?.[1]
  const exemplos = idioma ? EXEMPLOS[idioma] : undefined
  if (!exemplos) return ''
  return `\n\n# Exemplos de referência (${idioma}; não são fontes nem texto a copiar)\n\n${SECOES_POR_ETAPA[etapa].map((s) => exemplos[s]).join('\n\n')}`
}
