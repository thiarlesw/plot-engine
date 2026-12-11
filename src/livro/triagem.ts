// Triagens mecânicas para o auditor: pistas, não achados nem trava.
// - `triagemDeVoz` e o bloco do pedido: plot/voz-auditoria.js:1-73. No Bun o bloco entrava no dossiê do auditor
//   (plot/servidor-mcp.js:432-458), com as fontes de VOZ da reserva; aqui as fontes são `# VOZ` e regras do dossiê.
// - `conferirRegistro`: registro.js:1-74, base contra candidato, só em pt-BR (estado.js:3181-3190).
// - Peneira anti-IA e repetição (07/12/2026): custo zero em código antes dos auditores especialistas.

// São pistas, não violações. Literais recorrentes do diagnóstico V2 e sinais de glosa/fecho.
const HISTORICO: Array<[string, string]> = [
  ['fórmula recorrente', 'I let it'],
  ['fórmula recorrente', "I've never"],
  ['fórmula recorrente', 'deixo de lado'],
  ['possível glosa', "that's when I understood"],
  ['possível glosa', 'foi então que entendi'],
]
const LIMITE = 30
const LIMITE_ANTI_IA = 40
const palavrasDeVoz = (texto: string): string[] =>
  texto.toLowerCase().normalize('NFC').replace(/’/g, "'").match(/[\p{L}\p{M}\p{N}]+(?:'[\p{L}\p{M}\p{N}]+)*/gu) ?? []

export type PistaDeVoz = { linha: number; tipo: string; literal: string; anterior: number | null }
export type PistaAntiIa = { linha: number; linhas?: number[]; tipo: string; detalhe: string }

const LITERAL_COM_META = /\b(?:X|Y|Z|N|V|P|L)\b/u

function regrasDeVoz(fontes: readonly string[]) {
  const regras = new Map<string, string>()
  const add = (tipo: string, literal: string, exigirMultiPalavra = true) => {
    if (LITERAL_COM_META.test(literal)) return
    const tokens = palavrasDeVoz(literal)
    if (!tokens.length || tokens.length > 20) return
    if (exigirMultiPalavra && tokens.length < 2) return
    regras.set(tokens.join(' '), tipo)
  }
  for (const [tipo, literal] of HISTORICO) add(tipo, literal, false)
  // Itens marcados sob `## Padrões para triagem de voz` OU literais entre aspas em linhas de
  // `Fora da prosa:`, `Vigiados`, `Proibido`/`Proibidos` nas fontes de VOZ / Regras do livro.
  for (const voz of fontes) {
    let secao = 0
    for (const linha of voz.split(/\r?\n/)) {
      const heading = /^(#{1,6}) (.+?)\s*$/.exec(linha)
      if (heading) {
        if (secao && heading[1]!.length <= secao) secao = 0
        if (heading[2]!.toLowerCase() === 'padrões para triagem de voz') secao = heading[1]!.length
        continue
      }
      if (secao) {
        const item = /^\s*[-*] `([^`]+)`(?:\s|$)/.exec(linha)
        if (item) add('literal da VOZ', item[1]!, false)
        continue
      }
      const ehRegraLiteral = /(?:Fora da prosa:|Vigiados\b|Proibid[oa]s?\b)/iu.test(linha)
      if (!ehRegraLiteral) continue
      const ehVigiado = /\bVigiados\b/iu.test(linha)
      for (const m of linha.matchAll(/"([^"\n]{3,80})"/g)) {
        const trecho = m[1]!
        const depois = linha.slice((m.index ?? 0) + m[0].length)
        // Evita capturar conector comum como "como se" quando a regra diz `"como se" em série`.
        if (/^\s*em série\b/i.test(depois)) continue
        add('regra da VOZ/livro', trecho, !ehVigiado)
      }
    }
  }
  return [...regras].map(([literal, tipo]) => ({ literal, tipo }))
}

export function triagemDeVoz(texto: string, fontes: readonly string[]): { pistas: PistaDeVoz[]; omitidas: number } {
  const regras = regrasDeVoz(fontes)
  const fechos = new Map<string, number>()
  const pistas: PistaDeVoz[] = []
  let omitidas = 0
  let paragrafo: string[] = []
  let fim = 0
  const add = (linha: number, tipo: string, literal: string, anterior: number | null = null) => {
    if (pistas.length < LIMITE) pistas.push({ linha, tipo, literal, anterior })
    else omitidas++
  }
  const fechar = () => {
    if (paragrafo.length >= 5) {
      const final = paragrafo.join(' ')
      const anterior = fechos.get(final)
      if (anterior) add(fim, 'fecho repetido', final, anterior)
      else fechos.set(final, fim)
    }
    paragrafo = []
  }
  const corpo = texto.replace(/^---\r?\n[\s\S]*?\r?\n---(?=\r?\n|$)/, (cab) => cab.replace(/[^\r\n]/g, ''))
  const linhas = corpo.split(/\r?\n/)
  for (let i = 0; i < linhas.length; i++) {
    const linha = linhas[i]!
    if (!linha.trim() || /^\s*(?:#{1,6} |(?:\*\s*){3,}$|(?:-\s*){3,}$)/.test(linha)) {
      fechar()
      continue
    }
    const tokens = palavrasDeVoz(linha)
    if (!tokens.length) continue
    fim = i + 1
    paragrafo = paragrafo.concat(tokens).slice(-5)
    const normalizada = ` ${tokens.join(' ')} `
    for (const { literal, tipo } of regras) if (normalizada.includes(` ${literal} `)) add(fim, tipo, literal)
  }
  fechar()
  return { pistas, omitidas }
}

const RUIDO_AMBIENTE: ReadonlyArray<{ nome: string; regex: RegExp }> = [
  { nome: 'ar-condicionado', regex: /\bar[- ]condicionado\b/giu },
  { nome: 'zumbido de fundo', regex: /\bzumbid[oa]s?\b/giu },
  { nome: 'bipe de aparelho', regex: /\bbipes?\b/giu },
  { nome: 'ronco de motor/aparelho', regex: /\bronco\s+d[oa]\b/giu },
  { nome: 'tique-taque', regex: /\btique[- ]taque\b/giu },
  { nome: 'lâmpada fluorescente', regex: /\blâmpada[s]?\s+fluorescente[s]?\b/giu },
  { nome: 'maçaneta', regex: /\bmaçaneta[s]?\b/giu },
  { nome: 'pausa "parei pra respirar"', regex: /\bparei\s+(?:pra|para)\s+respirar\b/giu },
]

const RE_NAO_ERA = /\bnão\s+(?:era|estava|foi|parecia|vinha|tinha)\b[^.!?\n]{1,60}[.,;—–]\s*(?:mas\s+sim\s+|mas\s+)?(?:era|estava|foi|parecia|vinha|tinha)\b/giu
const RE_NAO_SO = /\bnão\s+(?:só|apenas)\b[^.!?\n]{1,60},\s*mas\b/giu
const RE_FALA_PARTIDA = /^\s*—[^—\n]+,\s*(?:disse|falou|respondeu|perguntou|pediu|murmurou|emendou|cortou|avisou|gritou)\b[^.\n]*(?:\.\s*—|\.\s*$)/iu

const PALAVRAS_FUNCIONAIS_PT = new Set([
  'about', 'acima', 'agora', 'ainda', 'algo', 'alguém', 'algum', 'alguma', 'alguns', 'algumas', 'antes', 'apenas', 'aqui',
  'assim', 'atrás', 'através', 'baixo', 'bastante', 'bem', 'cada', 'caso', 'cedo', 'certa', 'certo', 'chegar', 'chegou',
  'coisa', 'coisas', 'como', 'comigo', 'contra', 'dali', 'daquela', 'daquele', 'daqui', 'debaixo', 'deixar', 'deixei',
  'deixou', 'dela', 'delas', 'dele', 'deles', 'demais', 'dentro', 'depois', 'desde', 'dessa', 'desse', 'desta', 'deste',
  'deve', 'devia', 'disse', 'dizer', 'dizia', 'dois', 'duas', 'donde', 'duas', 'embora', 'enquanto', 'então', 'entre',
  'eram', 'essa', 'essas', 'esse', 'esses', 'esta', 'estão', 'estar', 'estas', 'estava', 'estavam', 'este', 'esteve',
  'estou', 'fala', 'falar', 'falou', 'fazem', 'fazer', 'fazia', 'feito', 'fica', 'ficar', 'ficou', 'fiquei', 'fora',
  'foram', 'fosse', 'gente', 'havia', 'hoje', 'hora', 'horas', 'isso', 'isto', 'já', 'jeito', 'junto', 'lado', 'logo',
  'longe', 'lugar', 'maior', 'mais', 'mandei', 'mandou', 'meio', 'melhor', 'menor', 'menos', 'mesma', 'mesmo', 'meu',
  'meus', 'minha', 'minhas', 'muito', 'muita', 'muitos', 'nada', 'naquela', 'naquele', 'nela', 'nele', 'nem', 'nenhum',
  'nenhuma', 'nessa', 'nesse', 'nesta', 'neste', 'ninguém', 'nisso', 'noite', 'nossa', 'nosso', 'nova', 'novo', 'numa',
  'nunca', 'olhar', 'olhei', 'olhou', 'onde', 'ontem', 'outra', 'outras', 'outro', 'outros', 'para', 'parece', 'parecia',
  'parte', 'passa', 'passar', 'passou', 'peguei', 'pegou', 'pela', 'pelas', 'pelo', 'pelos', 'perto', 'pode', 'podem',
  'poder', 'podia', 'ponto', 'porque', 'pouco', 'pouca', 'precisa', 'primeiro', 'primeira', 'puxei', 'puxou', 'qual',
  'quando', 'quanto', 'quase', 'quatro', 'quem', 'quer', 'queria', 'quero', 'quis', 'resto', 'sabe', 'sabia', 'sair',
  'saiu', 'segunda', 'segundo', 'seja', 'sempre', 'sendo', 'seria', 'seus', 'sido', 'sim', 'sobre', 'sozinho', 'suas',
  'talvez', 'também', 'tanto', 'tarde', 'tava', 'tavam', 'tempo', 'tenho', 'terceira', 'tinha', 'tinham', 'tirar', 'tirou',
  'toda', 'todas', 'todo', 'todos', 'três', 'tudo', 'umas', 'único', 'única', 'vários', 'vezes', 'vieram', 'vim', 'vindo',
  'você', 'vocês', 'volta', 'voltar', 'voltei', 'voltou',
])

const HEDGES_SIMPLES = new Set(['quase', 'talvez', 'meio'])

/** O português do livro (`pt`, `pt-BR`, `pt-PT`…): só nele rodam as listas e os moldes em português da peneira. */
export function idiomaEhPortugues(idioma: string | undefined): boolean {
  return !!idioma && /^pt(?:-|$)/iu.test(idioma.trim())
}

/**
 * Peneira determinística anti-IA e repetição (custo zero antes de chamar os auditores).
 * Flagra ruído de fundo óbvio, repetição excessiva de termo concreto, "não era X, era Y",
 * hedges empilhados em janela de 100 palavras e excesso de fala partida pela rubrica.
 * As listas e os moldes são de português: fora de `pt`/`pt-BR` nenhuma categoria roda
 * (a repetição inclusive, porque sem a lista de palavras funcionais do idioma ela acusaria palavra comum).
 */
export function triagemAntiIa(
  texto: string,
  opcoes: { nomesIgnorados?: readonly string[]; minRepeticoes?: number; planoDoCapitulo?: string; idioma?: string } = {},
): PistaAntiIa[] {
  if (!idiomaEhPortugues(opcoes.idioma)) return []
  const corpo = texto.replace(/^---\r?\n[\s\S]*?\r?\n---(?=\r?\n|$)/, (cab) => cab.replace(/[^\r\n]/g, ''))
  const linhas = corpo.split(/\r?\n/)
  const ignorados = new Set((opcoes.nomesIgnorados ?? []).map((n) => n.toLowerCase().normalize('NFC')))
  const minRep = opcoes.minRepeticoes ?? 3
  const ruidosPermitidosNoPlano = new Set<string>()
  if (opcoes.planoDoCapitulo) {
    for (const r of RUIDO_AMBIENTE) {
      r.regex.lastIndex = 0
      if (r.regex.test(opcoes.planoDoCapitulo)) ruidosPermitidosNoPlano.add(r.nome)
    }
  }

  const pistas: PistaAntiIa[] = []
  const contagemTermo = new Map<string, number[]>()
  const contagemRuido = new Map<string, number[]>()
  const falasPartidas: number[] = []
  const tokensJanela: Array<{ token: string; linha: number }> = []

  for (let i = 0; i < linhas.length; i++) {
    const linha = linhas[i]!
    const numLinha = i + 1
    if (!linha.trim()) continue

    // 1. Ruído ambiente / muleta óbvia (quando explicitamente pedido pelo plano, não dispara por uso isolado)
    for (const r of RUIDO_AMBIENTE) {
      r.regex.lastIndex = 0
      const m = r.regex.exec(linha)
      if (m) {
        if (!ruidosPermitidosNoPlano.has(r.nome)) {
          pistas.push({ linha: numLinha, tipo: 'ruído óbvio / muleta de ambiente', detalhe: `${r.nome}: "${m[0]}"` })
        }
        const ls = contagemRuido.get(r.nome)
        if (ls) ls.push(numLinha)
        else contagemRuido.set(r.nome, [numLinha])
      }
    }

    // 2. Tells sintáticos: "não era X, era Y" e "não só X, mas Y"
    for (const [tipo, re] of [
      ['molde "não era X, era Y"', RE_NAO_ERA],
      ['molde "não só X, mas Y"', RE_NAO_SO],
    ] as const) {
      re.lastIndex = 0
      const m = re.exec(linha)
      if (m) pistas.push({ linha: numLinha, tipo, detalhe: JSON.stringify(m[0]) })
    }

    // 3. Fala partida pela rubrica
    if (RE_FALA_PARTIDA.test(linha)) falasPartidas.push(numLinha)

    // 4. Tokens para repetição de elemento concreto e janela de hedges
    const tokensLinha = linha.toLowerCase().normalize('NFC').match(/[\p{L}\p{M}]+(?:-[\p{L}\p{M}]+)*/gu) ?? []
    for (const tok of tokensLinha) {
      tokensJanela.push({ token: tok, linha: numLinha })
      if (tok.length < 5 && !tok.includes('-')) continue
      if (PALAVRAS_FUNCIONAIS_PT.has(tok) || ignorados.has(tok)) continue
      const lista = contagemTermo.get(tok)
      if (lista) lista.push(numLinha)
      else contagemTermo.set(tok, [numLinha])
    }
  }

  // 5a. Resumo de ruído óbvio repetido (>= 2, ou >= 3 se o plano pediu aquele elemento)
  for (const [nome, ls] of contagemRuido.entries()) {
    const limite = ruidosPermitidosNoPlano.has(nome) ? 3 : 2
    if (ls.length >= limite) {
      const unicas = [...new Set(ls)]
      pistas.push({
        linha: unicas[0]!,
        linhas: unicas,
        tipo: 'ruído óbvio repetido',
        detalhe: `${nome} aparece ${ls.length}× (L${unicas.join(', L')})`,
      })
    }
  }

  // 5b. Repetição excessiva de elemento/palavra concreta no capítulo (>= minRep)
  const repetidos = [...contagemTermo.entries()]
    .filter(([, ls]) => ls.length >= minRep)
    .sort((a, b) => b[1].length - a[1].length)
    .slice(0, 8)
  for (const [termo, ls] of repetidos) {
    const unicas = [...new Set(ls)]
    pistas.push({
      linha: ls[0]!,
      linhas: unicas,
      tipo: 'repetição no capítulo',
      detalhe: `"${termo}" aparece ${ls.length}× (L${unicas.join(', L')})`,
    })
  }

  // 6. Excesso de fala partida pela rubrica
  if (falasPartidas.length >= 4) {
    pistas.push({
      linha: falasPartidas[0]!,
      linhas: falasPartidas,
      tipo: 'excesso de fala partida pela rubrica',
      detalhe: `${falasPartidas.length} falas partidas (L${falasPartidas.join(', L')})`,
    })
  }

  // 7. Hedges acumulados (>= 3 em janela de 100 palavras)
  const hedgePosicoes: Array<{ idx: number; linha: number; termo: string }> = []
  for (let i = 0; i < tokensJanela.length; i++) {
    const t = tokensJanela[i]!.token
    const prox = tokensJanela[i + 1]?.token
    const prox2 = tokensJanela[i + 2]?.token
    if (HEDGES_SIMPLES.has(t)) hedgePosicoes.push({ idx: i, linha: tokensJanela[i]!.linha, termo: t })
    else if (t === 'um' && prox === 'pouco') hedgePosicoes.push({ idx: i, linha: tokensJanela[i]!.linha, termo: 'um pouco' })
    else if (t === 'uma' && prox === 'espécie' && prox2 === 'de') {
      hedgePosicoes.push({ idx: i, linha: tokensJanela[i]!.linha, termo: 'uma espécie de' })
    }
  }
  let ultimaJanelaReportada = -100
  for (let i = 0; i <= hedgePosicoes.length - 3; i++) {
    const inicio = hedgePosicoes[i]!
    const terceiro = hedgePosicoes[i + 2]!
    if (terceiro.idx - inicio.idx < 100 && inicio.idx - ultimaJanelaReportada >= 50) {
      ultimaJanelaReportada = terceiro.idx
      const termos = [inicio.termo, hedgePosicoes[i + 1]!.termo, terceiro.termo].join(', ')
      pistas.push({
        linha: inicio.linha,
        tipo: 'hedges acumulados (janela 100 palavras)',
        detalhe: `${termos} (L${inicio.linha}–L${terceiro.linha})`,
      })
    }
  }

  return pistas.slice(0, LIMITE_ANTI_IA)
}

/** A seção `# VOZ` do dossiê (livro/livro.ts, `montarDossie`): de `# VOZ` até `# CANON`. Vazia se o dossiê não a tem. */
export function vozDoDossie(dossie: string): string {
  const mInicio = /(?:^|\n)# VOZ\n\n/.exec(dossie)
  if (!mInicio) return ''
  const inicio = mInicio.index + mInicio[0].length
  const mFim = /\n\n# (?:CANON|Plano:|CONTINUIDADE|Final|Memória)/.exec(dossie.slice(inicio))
  return (mFim ? dossie.slice(inicio, inicio + mFim.index) : dossie.slice(inicio)).trimEnd()
}

/** Papel declarado no título de uma seção do dossiê (`# Plano: … [papel: rules]`), escrito por `montarDossie`. */
export function papelDeclaradoNoTitulo(titulo: string): string | undefined {
  return /\[papel:\s*([^\]]+)\]/u.exec(titulo)?.[1]?.trim().toLowerCase()
}

const tokensDeNome = (texto: string): string[] =>
  texto.toLowerCase().normalize('NFC').match(/[\p{L}\p{M}]{4,}/gu) ?? []

/**
 * Fontes e nomes para a peneira, sem adivinhar pelo nome do arquivo nem por título de projeto:
 * fontes são a voz do dossiê e as seções de plano declaradas com papel `rules` no `livro.json`;
 * nomes são o narrador do capítulo e os personagens que o livro declara (`pessoas`), que o cabeçalho
 * do dossiê traz. Sem essas declarações, a lista de nomes pode vir vazia — a peneira segue sem eles.
 */
export function extrairFontesENomesDoDossie(dossie: string): { fontes: string[]; nomes: string[] } {
  const fontes: string[] = []
  const voz = vozDoDossie(dossie)
  if (voz) fontes.push(voz)

  for (const m of dossie.matchAll(/(?:^|\n)(# Plano:[^\n]*\n\n)([\s\S]*?)(?=\n\n# [A-ZÁÉÍÓÚ]|$)/giu)) {
    if (m[2] && papelDeclaradoNoTitulo(m[1]!) === 'rules') fontes.push(m[2])
  }

  const nomes = new Set<string>()
  for (const rotulo of ['Narrador', 'Personagens conhecidos']) {
    const valor = new RegExp(`^${rotulo}:\\s*(.+)$`, 'mu').exec(dossie)?.[1]
    if (valor) for (const tok of tokensDeNome(valor)) nomes.add(tok)
  }
  return { fontes, nomes: [...nomes] }
}

/** Seção do pedido do auditor com a triagem de VOZ + peneira anti-IA (custo zero, pistas para conferência). */
export function secaoTriagemDeVoz(
  texto: string,
  fontes: readonly string[],
  opcoes: { nomesIgnorados?: readonly string[]; planoDoCapitulo?: string; idioma?: string } = {},
): string {
  const { pistas, omitidas } = triagemDeVoz(texto, fontes)
  const antiIa = triagemAntiIa(texto, { nomesIgnorados: opcoes.nomesIgnorados, planoDoCapitulo: opcoes.planoDoCapitulo, idioma: opcoes.idioma })
  const semPistas = !pistas.length && !antiIa.length
  return [
    '\n\n# Triagem mecânica de VOZ (pistas, não achados)',
    '',
    'Confira no contexto do candidato e da VOZ. Ocorrência ou ausência não determina parecer ou severidade.',
    '',
    ...pistas.map(({ linha, tipo, literal, anterior }) => `- L${linha}: ${tipo} — ${JSON.stringify(literal)}${anterior ? ` (também L${anterior})` : ''}.`),
    ...antiIa.map(({ linha, tipo, detalhe }) => `- L${linha}: ${tipo} — ${detalhe}.`),
    ...(semPistas ? ['Nenhuma pista literal nesta triagem; a leitura de VOZ continua obrigatória.'] : []),
    ...(omitidas ? [`${omitidas} ocorrências além do limite de exibição.`] : []),
  ].join('\n')
}

// Conferência de registro entre a base e o candidato revisado.
//
// Reescrita por LLM tende a formalizar a voz: "pra" vira "para", "tá" vira
// "está", a primeira pessoa rareia (arXiv:2604.22142, 2026: contrações -31%,
// primeira pessoa -9%, mesmo com pedido de edição mínima). Este módulo só
// conta. Não edita, não aprova e não reprova: o número vai para o auditor,
// que lê os trechos e decide se houve perda de voz.

const COLOQUIAIS = ['pra', 'pras', 'pro', 'pros', 'tá', 'tô', 'tava', 'tavam', 'né', 'cê', 'a gente']
const PRIMEIRA_PESSOA = ['eu', 'me', 'mim', 'comigo', 'meu', 'meus', 'minha', 'minhas']

const LIMITE_PALAVRAS_BASE = 300
const MINIMO_COLOQUIAL = 5
const QUEDA_COLOQUIAL = 0.2
const MINIMO_PRIMEIRA = 20
const QUEDA_PRIMEIRA = 0.1

function palavrasDeRegistro(texto: string): string[] {
  return texto.toLowerCase().match(/[\p{L}\p{M}]+(?:-[\p{L}\p{M}]+)*/gu) ?? []
}

function contar(texto: string) {
  const lista = palavrasDeRegistro(texto)
  const freq = new Map<string, number>()
  for (const p of lista) freq.set(p, (freq.get(p) ?? 0) + 1)
  const formas: Record<string, number> = {}
  for (const f of COLOQUIAIS) {
    if (f === 'a gente') {
      const n = (texto.toLowerCase().match(/(?<![\p{L}\p{M}])a gente(?![\p{L}\p{M}])/gu) ?? []).length
      if (n) formas[f] = n
    } else if (freq.get(f)) {
      formas[f] = freq.get(f)!
    }
  }
  const coloquial = Object.values(formas).reduce((a, b) => a + b, 0)
  const primeiraPessoa = PRIMEIRA_PESSOA.reduce((a, f) => a + (freq.get(f) ?? 0), 0)
  return { palavras: lista.length, coloquial, primeiraPessoa, formas }
}

function porMil(n: number, total: number): number {
  return total ? Math.round((n / total) * 10000) / 10 : 0
}

function queda(antes: number, depois: number): number {
  return antes ? (antes - depois) / antes : 0
}

export type AlertaDeRegistro = { tipo: 'coloquial'; queda: number; formas: string[] } | { tipo: 'primeira_pessoa'; queda: number }

export function conferirRegistro(textoBase: string, textoCandidato: string) {
  const base = contar(textoBase || '')
  const candidato = contar(textoCandidato || '')
  const alertas: AlertaDeRegistro[] = []
  if (base.palavras >= LIMITE_PALAVRAS_BASE) {
    const taxaBase = base.coloquial / base.palavras
    const taxaCand = candidato.palavras ? candidato.coloquial / candidato.palavras : 0
    if (base.coloquial >= MINIMO_COLOQUIAL && queda(taxaBase, taxaCand) >= QUEDA_COLOQUIAL) {
      const sumiram = Object.keys(base.formas)
        .filter((f) => (candidato.formas[f] ?? 0) < base.formas[f]!)
        .map((f) => `${f} ${base.formas[f]}→${candidato.formas[f] ?? 0}`)
      alertas.push({ tipo: 'coloquial', queda: Math.round(queda(taxaBase, taxaCand) * 100), formas: sumiram })
    }
    const pBase = base.primeiraPessoa / base.palavras
    const pCand = candidato.palavras ? candidato.primeiraPessoa / candidato.palavras : 0
    if (base.primeiraPessoa >= MINIMO_PRIMEIRA && queda(pBase, pCand) >= QUEDA_PRIMEIRA) {
      alertas.push({ tipo: 'primeira_pessoa', queda: Math.round(queda(pBase, pCand) * 100) })
    }
  }
  const resumo = (c: ReturnType<typeof contar>) => ({
    palavras: c.palavras,
    coloquialPorMil: porMil(c.coloquial, c.palavras),
    primeiraPessoaPorMil: porMil(c.primeiraPessoa, c.palavras),
    formas: c.formas,
  })
  return { version: 1 as const, base: resumo(base), candidato: resumo(candidato), alertas }
}

/**
 * Seção do pedido do auditor com a conferência de registro. Só entra com base (reauditoria), em português e com alerta:
 * a instrução do Bun (agents/autonovel-auditor.md:399) manda comparar os trechos "com `alertas` não vazio".
 */
export function secaoRegistro(base: string | undefined, candidato: string, idioma: string | undefined): string {
  if (base === undefined || !idiomaEhPortugues(idioma)) return ''
  const registro = conferirRegistro(base, candidato)
  if (!registro.alertas.length) return ''
  return (
    '\n\n# Registro (contagem do motor, pistas, não achados)\n\n' +
    'O motor contou marcas de oralidade e de primeira pessoa na base e no candidato. Compare os trechos editados e veja se a fala ou a narração ficaram mais formais do que a VOZ manda. ' +
    'A perda que contraria a VOZ é `regression`, com o trecho da base em `comparison`. A queda que vem de corte legítimo ou de uma fala que mudou de personagem não é achado. ' +
    'O número aponta onde olhar e não serve de evidência.\n\n' +
    JSON.stringify(registro)
  )
}
