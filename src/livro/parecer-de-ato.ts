// Pedido e conferência do parecer do revisor de ato. O revisor lê os arquivos do livro por conta própria, então o pedido só diz a
// tarefa e lista os caminhos; o texto do livro não vai no prompt. A conferência do motor é a das citações, como a do auditor
// (livro/validacao.ts): cada linha `Trecho:` do parecer precisa existir literalmente em algum capítulo do ato.
import { findCitation } from './citacao'

export type ArquivoDoPedido = { caminho: string; descricao: string }

export type GravidadeDeAto = 'erro' | 'risco' | 'gosto'

export type AchadoDeAto = {
  indice: number
  capitulo: string
  trecho: string
  problema: string
  gravidade: GravidadeDeAto
  sugestao: string
}

export function pedidoRevisorDeAto(args: {
  livro: string
  ato: string
  titulo?: string
  capitulos: ArquivoDoPedido[]
  referencias: ArquivoDoPedido[]
  volta?: number
  /** Idioma do livro (`livro.json`, `language`): o parecer é escrito nele. */
  idioma?: string
  /**
   * Carta ao escritor do ato fechado antes deste (a do revisor e a do segundo leitor, juntas): o revisor não lê `pareceres/`,
   * por isso ela vai no pedido. As instruções dele mandam conferir nos capítulos o que ela pediu. Fora no ato `livro`.
   */
  cartaAnterior?: string
}): string {
  const alvo =
    args.ato === 'livro'
      ? `o livro inteiro "${args.livro}"`
      : `o ato "${args.ato}"${args.titulo ? ` (${args.titulo})` : ''} do livro "${args.livro}"`
  const lista = (itens: ArquivoDoPedido[]) => itens.map((i) => `- ${i.caminho}: ${i.descricao}`).join('\n')
  const releitura =
    args.volta && args.volta > 1
      ? `\n\n# Releitura após correções (volta ${args.volta})\n\nOs capítulos foram atualizados após a revisão anterior. Releia todos os capítulos do zero. Se não restar nenhum achado, escreva explicitamente "Nenhum achado." na seção \`## Micro\`.`
      : ''
  const carta = args.cartaAnterior?.trim()
    ? `\n\n# Carta do ato anterior\n\nO escritor leu esta carta antes de escrever os capítulos deste ato.\n\n${args.cartaAnterior.trim()}`
    : ''
  return (
    `# Pedido\n\nRevise ${alvo}. Sua pasta de trabalho é a raiz do livro e os caminhos abaixo são relativos a ela. Leia você mesmo cada arquivo, ` +
    `todos os capítulos inteiros e linha a linha, antes de escrever o parecer; não amostre. Você só lê: não grave nada.\n\n` +
    (args.idioma ? `Idioma do livro: ${args.idioma}. Escreva o parecer nesse idioma.\n\n` : '') +
    `# Capítulos, em ordem\n\n${lista(args.capitulos)}\n\n# Referências\n\n${lista(args.referencias)}${carta}${releitura}\n\n` +
    `# Entrega\n\nResponda só com o parecer em Markdown, no formato das suas instruções. Se não houver nenhum achado no Micro, escreva "Nenhum achado." na seção \`## Micro\`.`
  )
}

export function pedidoRevisorDeAtoComErro(pedido: string, erros: string[]): string {
  return `${pedido}\n\n# Erro na resposta anterior\n\nO motor recusou o parecer anterior:\n${erros.map((e) => `- ${e}`).join('\n')}\n\nResponda de novo com o parecer completo, relendo os arquivos e copiando os trechos literalmente.`
}

/** Título da seção do dossiê do escritor que leva a carta do último ato fechado (livro/livro.ts, `montarDossie`). */
export const TITULO_CARTA_NO_DOSSIE = '# Carta do livro até aqui'

/**
 * Texto da seção `## Carta ao escritor` do parecer de ato, sem o título, até o próximo título de nível 1 ou 2 (ou o fim).
 * `undefined` se o parecer não a tem ou se ela está vazia. A carta é a última seção do parecer e não tem linhas `Trecho:`:
 * `conferirParecerDeAto` e `extrairAchadosDeAto` não a leem (a conferência de trechos olha só as linhas `Trecho:`, e os
 * achados só a seção `## Micro`).
 */
export function cartaAoEscritorDoParecer(parecer: string): string | undefined {
  const linhas = parecer.split(/\r?\n/)
  const inicio = linhas.findIndex((l) => /^##(?!#)\s*carta ao escritor\s*$/i.test(l.trim()))
  if (inicio < 0) return undefined
  let fim = linhas.length
  for (let i = inicio + 1; i < linhas.length; i++) {
    if (/^#{1,2}(?!#)\s+\S/.test(linhas[i]!.trim())) {
      fim = i
      break
    }
  }
  return linhas.slice(inicio + 1, fim).join('\n').trim() || undefined
}

/** Junta as cartas ao escritor (a do revisor de ato e a do segundo leitor), uma depois da outra, no mesmo bloco. */
export function juntarCartas(cartas: ReadonlyArray<string | undefined>): string | undefined {
  const presentes = cartas.map((c) => c?.trim()).filter((c): c is string => !!c)
  return presentes.length ? presentes.join('\n\n') : undefined
}

const ABRE = '"“«'
const FECHA = '"”»'
const LINHA_DE_TRECHO = /^\s*(?:[-*+]\s+)?(?:\*\*)?Trecho(?:\*\*)?\s*:\s*(?:\*\*)?\s*(.*?)\s*$/i

function extrairEntreAspas(resto: string): string | undefined {
  const letras = [...resto]
  const inicio = letras.findIndex((c) => ABRE.includes(c))
  const fim = letras.map((c, i) => (FECHA.includes(c) ? i : -1)).filter((i) => i >= 0).pop() ?? -1
  if (inicio < 0 || fim <= inicio) return undefined
  return letras.slice(inicio + 1, fim).join('').trim()
}

/** Os trechos citados no parecer: o que está entre aspas em cada linha `Trecho:`; `semAspas` conta as linhas sem aspas. */
export function trechosDoParecer(parecer: string): { trechos: string[]; semAspas: number } {
  const trechos: string[] = []
  let semAspas = 0
  for (const linha of parecer.split(/\r?\n/)) {
    const achado = LINHA_DE_TRECHO.exec(linha)
    if (!achado) continue
    const extraido = extrairEntreAspas(achado[1] ?? '')
    if (extraido === undefined) {
      semAspas++
      continue
    }
    trechos.push(extraido)
  }
  return { trechos, semAspas }
}

/** Extrai o conteúdo da seção `## Micro` até o próximo cabeçalho `## ` (ou fim do texto). */
export function secaoMicro(parecer: string): string | undefined {
  const linhas = parecer.split(/\r?\n/)
  const inicio = linhas.findIndex((l) => /^##(?!#)\s*micro\b/i.test(l.trim()))
  if (inicio < 0) return undefined
  let fim = linhas.length
  for (let i = inicio + 1; i < linhas.length; i++) {
    if (/^##(?!#)\s+\S/.test(linhas[i]!.trim())) {
      fim = i
      break
    }
  }
  return linhas.slice(inicio + 1, fim).join('\n').trim()
}

const SEM_ACHADOS_RE = /\b(?:nenhum\s+(?:achado|erro|problema|apontamento)|sem\s+(?:achados|erros|problemas|apontamentos)|zero\s+(?:achados|erros|problemas))\b/i
const CAMPO_MICRO_RE = /^\s*(?:[-*+]\s+)?(?:\*\*)?(?:Cap[ií]tulo|Trecho|Problema|Gravidade|Sugest[aã]o)(?:\*\*)?\s*:/i

function microSemAchados(micro: string): boolean {
  if (!micro.trim()) return false
  if (micro.split(/\r?\n/).some((l) => CAMPO_MICRO_RE.test(l))) return false
  return SEM_ACHADOS_RE.test(micro)
}

const CORTE = /…|\[\.\.\.\]|\.\.\./

function semMarcas(texto: string): string {
  return texto.replace(/[*_]/g, '')
}

/** O pedaço existe nos textos (pode se repetir: o que se exige é existir, e não ser único). */
function existeEm(pedaco: string, textos: readonly string[]): boolean {
  const procurado = pedaco.trim()
  if (procurado.length < 3) return true
  const acha = (texto: string, p: string) => {
    const r = findCitation(texto, p)
    return r.ok || r.ambiguous === true
  }
  return textos.some((t) => acha(t, procurado) || acha(semMarcas(t), semMarcas(procurado)))
}

export type ConferenciaDoParecer = { erros: string[]; citados: number; conferidos: number }

/**
 * Cada trecho citado precisa existir literalmente em algum dos capítulos do ato (com a tolerância de `findCitation` para aspas,
 * travessões e espaços; "…" no meio pede cada parte, na ordem solta). Parecer sem nenhum trecho citado só é aceito quando
 * a seção `## Micro` declara explicitamente ausência de achados (ex.: "Nenhum achado.").
 */
export function conferirParecerDeAto(parecer: string, capitulos: readonly string[]): ConferenciaDoParecer {
  const erros: string[] = []
  if (!parecer.trim()) return { erros: ['O parecer veio vazio.'], citados: 0, conferidos: 0 }
  const { trechos, semAspas } = trechosDoParecer(parecer)
  if (semAspas) erros.push(`${semAspas} linha(s) "Trecho:" sem o trecho entre aspas.`)
  if (!trechos.length) {
    const micro = secaoMicro(parecer)
    if (micro !== undefined && microSemAchados(micro) && !semAspas) {
      return { erros: [], citados: 0, conferidos: 0 }
    }
    erros.push('O parecer não cita nenhum trecho: cada achado do Micro precisa de uma linha "Trecho:" com o trecho literal entre aspas.')
  }
  let conferidos = 0
  for (const trecho of trechos) {
    const partes = trecho.split(CORTE).map((p) => p.trim()).filter(Boolean)
    if (partes.length && partes.every((p) => existeEm(p, capitulos))) conferidos++
    else erros.push(`Trecho que não existe literalmente nos capítulos do ato: "${trecho.length > 120 ? `${trecho.slice(0, 120)}…` : trecho}". Copie o trecho do arquivo.`)
  }
  return { erros, citados: trechos.length, conferidos }
}

/** As sete dimensões do parecer, na ordem do papel (porte do motor anterior). */
export const DIMENSOES = ['creative_quality', 'emergent_potential', 'structure', 'character', 'relationship', 'voice', 'texture'] as const
const JULGAMENTOS = ['realized', 'underdeveloped', 'not_applicable'] as const
export type Dimensao = { nome: (typeof DIMENSOES)[number]; julgamento: (typeof JULGAMENTOS)[number]; trechos: number; justificativa: string }

const LINHA_DE_JULGAMENTO = /^\s*(?:[-*+]\s+)?(?:\*\*)?Julgamento(?:\*\*)?\s*:\s*(?:\*\*)?\s*(.*?)\s*$/i

/** O julgamento que aparece primeiro no texto (não o primeiro da lista `JULGAMENTOS`). */
function primeiroJulgamento(texto: string): Dimensao['julgamento'] | undefined {
  let melhor: { j: Dimensao['julgamento']; i: number } | undefined
  for (const j of JULGAMENTOS) {
    const i = texto.search(new RegExp(`\\b${j}\\b`))
    if (i >= 0 && (!melhor || i < melhor.i)) melhor = { j, i }
  }
  return melhor?.j
}

/** Conteúdo da seção `## Dimensões` (ou `## Dimensoes`) até o próximo `## `; `undefined` se falta. */
function secaoDimensoes(parecer: string): string | undefined {
  const linhas = parecer.split(/\r?\n/)
  const inicio = linhas.findIndex((l) => /^##(?!#)\s*dimens[õo]es\b/i.test(l.trim()))
  if (inicio < 0) return undefined
  const fim = linhas.findIndex((l, i) => i > inicio && /^##(?!#)\s+\S/.test(l.trim()))
  return linhas.slice(inicio + 1, fim < 0 ? undefined : fim).join('\n')
}

/**
 * Confere a seção `## Dimensões` do parecer de ato com as regras do motor anterior para `assessment`:
 * as sete dimensões, cada uma uma vez, com julgamento `realized`, `underdeveloped` ou `not_applicable`;
 * justificativa não vazia; `voice` e `texture` nunca `not_applicable`; `realized` e `underdeveloped` com ao menos uma linha
 * `**Trecho:**` (a citação em si é conferida por `conferirParecerDeAto`, como as do Micro). Achado 6 da auditoria contra o
 * Bun (06/12/2026): o motor ignorava a seção que o papel pede.
 */
export function conferirDimensoes(parecer: string): { erros: string[]; dimensoes: Dimensao[] } {
  const secao = secaoDimensoes(parecer)
  if (secao === undefined) return { erros: ['O parecer não traz a seção "## Dimensões" com as sete dimensões.'], dimensoes: [] }
  const blocos = new Map<string, string[]>()
  const repetidas = new Set<string>()
  let atual: string[] | undefined
  for (const linha of secao.split(/\r?\n/)) {
    const sub = /^###+\s+(.+)$/.exec(linha.trim())
    if (sub) {
      const nome = (sub[1]!.replace(/[`*]/g, '').trim().match(/[a-z][a-z_]*[a-z]/i)?.[0] ?? '').toLowerCase()
      if (blocos.has(nome)) repetidas.add(nome)
      atual = []
      blocos.set(nome, atual)
      continue
    }
    atual?.push(linha)
  }
  const erros: string[] = []
  const dimensoes: Dimensao[] = []
  for (const nome of repetidas) erros.push(`Dimensão repetida em "## Dimensões": ${nome}.`)
  for (const nome of DIMENSOES) {
    const bloco = blocos.get(nome)
    if (!bloco) {
      erros.push(`Falta a dimensão ${nome} em "## Dimensões" (um subtítulo ### por dimensão).`)
      continue
    }
    // O julgamento vem da linha `Julgamento:` quando ela existe; sem rótulo, do primeiro julgamento do bloco, que o papel
    // pede antes da justificativa. Segunda auditoria contra o Bun, achado 2b: procurado no bloco inteiro, "realized" na
    // justificativa ganhava de "underdeveloped" no julgamento.
    const rotulada = bloco.find((l) => LINHA_DE_JULGAMENTO.test(l))
    const julgamento = primeiroJulgamento(rotulada ? LINHA_DE_JULGAMENTO.exec(rotulada)![1]! : bloco.filter((l) => !LINHA_DE_TRECHO.test(l)).join('\n'))
    if (!julgamento) {
      erros.push(`Dimensão ${nome} sem julgamento (realized, underdeveloped ou not_applicable).`)
      continue
    }
    const trechos = bloco.filter((l) => LINHA_DE_TRECHO.test(l)).length
    const justificativa = bloco
      .filter((l) => !LINHA_DE_TRECHO.test(l))
      .join(' ')
      .replace(new RegExp(`\\b(?:${JULGAMENTOS.join('|')})\\b`, 'g'), ' ')
      .replace(/(?:\*\*)?(?:julgamento|justificativa)(?:\*\*)?\s*:/gi, ' ')
      .replace(/[-*_`:\s]+/g, ' ')
      .trim()
    if (!justificativa) erros.push(`Dimensão ${nome} sem justificativa.`)
    if ((nome === 'voice' || nome === 'texture') && julgamento === 'not_applicable') erros.push(`Dimensão ${nome} não admite not_applicable.`)
    if (julgamento !== 'not_applicable' && trechos === 0) erros.push(`Dimensão ${nome} (${julgamento}) sem linha "**Trecho:**" que sustente o julgamento.`)
    dimensoes.push({ nome, julgamento, trechos, justificativa })
  }
  return { erros, dimensoes }
}

/**
 * Dimensões julgadas `underdeveloped` no parecer (já conferido). No Bun, "underdeveloped" é "carente de intervenção"
 * e o ato só passa com o veredito editorial "pass" e todo achado
 * fechado (editoria.js:1507-1510 e 1643-1654). Segunda auditoria contra o Bun, achado 2a: o portão aprovava limpo com elas.
 */
export function dimensoesSubdesenvolvidas(parecer: string): Array<{ nome: Dimensao['nome']; justificativa: string }> {
  return conferirDimensoes(parecer)
    .dimensoes.filter((d) => d.julgamento === 'underdeveloped')
    .map(({ nome, justificativa }) => ({ nome, justificativa }))
}

type RascunhoDeAchado = {
  capitulo?: string
  trecho?: string
  problema?: string
  gravidadeBruta?: string
  sugestao?: string
}

function limparMarca(valor: string): string {
  return valor.replace(/^\*\*|\*\*$/g, '').replace(/`/g, '').trim()
}

function normalizarIdCapitulo(bruto: string, capitulosValidos?: readonly string[]): string {
  const limpo = limparMarca(bruto)
  if (capitulosValidos?.length) {
    const exato = capitulosValidos.find((id) => id.toLowerCase() === limpo.toLowerCase())
    if (exato) return exato
    const tokens = limpo.match(/[A-Za-z0-9][A-Za-z0-9._-]*/g) ?? []
    for (const tok of tokens) {
      const achado = capitulosValidos.find((id) => id.toLowerCase() === tok.toLowerCase())
      if (achado) return achado
    }
  }
  return limpo.match(/^([A-Za-z0-9][A-Za-z0-9._-]*)/)?.[1] ?? limpo
}

function normalizarGravidade(bruta: string | undefined): GravidadeDeAto | undefined {
  if (!bruta) return undefined
  const limpo = limparMarca(bruta).toLowerCase()
  const primeiro = /^([a-z]+)/.exec(limpo)?.[1]
  if (primeiro === 'erro' || primeiro === 'risco' || primeiro === 'gosto') return primeiro
  return undefined
}

const LINHA_CAPITULO = /^\s*(?:[-*+]\s+)?(?:\*\*)?Cap[ií]tulo(?:\*\*)?\s*:\s*(?:\*\*)?\s*(.*?)\s*$/i
const LINHA_PROBLEMA = /^\s*(?:[-*+]\s+)?(?:\*\*)?Problema(?:\*\*)?\s*:\s*(?:\*\*)?\s*(.*?)\s*$/i
const LINHA_GRAVIDADE = /^\s*(?:[-*+]\s+)?(?:\*\*)?Gravidade(?:\*\*)?\s*:\s*(?:\*\*)?\s*(.*?)\s*$/i
const LINHA_SUGESTAO = /^\s*(?:[-*+]\s+)?(?:\*\*)?Sugest[aã]o(?:\*\*)?\s*:\s*(?:\*\*)?\s*(.*?)\s*$/i

/**
 * Extrai e valida estruturalmente os achados da seção `## Micro` do parecer do revisor de ato.
 * Exige `Capítulo`, `Trecho` (entre aspas), `Problema` e `Gravidade` (`erro`, `risco` ou `gosto`).
 */
export function extrairAchadosDeAto(
  parecer: string,
  opcoes: { capitulosValidos?: readonly string[] } = {},
): { achados: AchadoDeAto[]; errosEstrutura: string[] } {
  const micro = secaoMicro(parecer)
  if (micro === undefined) {
    return { achados: [], errosEstrutura: ['O parecer não traz a seção "## Micro".'] }
  }
  if (microSemAchados(micro)) {
    return { achados: [], errosEstrutura: [] }
  }

  const blocos: RascunhoDeAchado[] = []
  let atual: RascunhoDeAchado | undefined
  let subtituloCapitulo: string | undefined

  const temConteudo = (b: RascunhoDeAchado | undefined) =>
    Boolean(b && (b.capitulo !== undefined || b.trecho !== undefined || b.problema !== undefined || b.gravidadeBruta !== undefined || b.sugestao !== undefined))

  const fecharAtual = () => {
    if (temConteudo(atual)) blocos.push(atual!)
    atual = undefined
  }

  for (const linha of micro.split(/\r?\n/)) {
    const sub = /^###+\s+(.+)$/.exec(linha.trim())
    if (sub) {
      fecharAtual()
      subtituloCapitulo = normalizarIdCapitulo(sub[1]!, opcoes.capitulosValidos)
      continue
    }

    const mCap = LINHA_CAPITULO.exec(linha)
    if (mCap) {
      if (atual && (atual.capitulo !== undefined || atual.trecho !== undefined || atual.problema !== undefined || atual.gravidadeBruta !== undefined)) {
        fecharAtual()
      }
      atual ??= {}
      atual.capitulo = normalizarIdCapitulo(mCap[1]!, opcoes.capitulosValidos)
      continue
    }

    const mTrecho = LINHA_DE_TRECHO.exec(linha)
    if (mTrecho) {
      if (atual && atual.trecho !== undefined) fecharAtual()
      atual ??= {}
      if (!atual.capitulo && subtituloCapitulo) atual.capitulo = subtituloCapitulo
      atual.trecho = extrairEntreAspas(mTrecho[1] ?? '') ?? ''
      continue
    }

    const mProb = LINHA_PROBLEMA.exec(linha)
    if (mProb) {
      atual ??= {}
      if (!atual.capitulo && subtituloCapitulo) atual.capitulo = subtituloCapitulo
      atual.problema = limparMarca(mProb[1]!)
      continue
    }

    const mGrav = LINHA_GRAVIDADE.exec(linha)
    if (mGrav) {
      atual ??= {}
      if (!atual.capitulo && subtituloCapitulo) atual.capitulo = subtituloCapitulo
      atual.gravidadeBruta = mGrav[1]!
      continue
    }

    const mSug = LINHA_SUGESTAO.exec(linha)
    if (mSug) {
      atual ??= {}
      if (!atual.capitulo && subtituloCapitulo) atual.capitulo = subtituloCapitulo
      atual.sugestao = limparMarca(mSug[1]!)
    }
  }
  fecharAtual()

  if (!blocos.length) {
    return {
      achados: [],
      errosEstrutura: ['A seção "## Micro" não traz achados no formato esperado nem declara "Nenhum achado.".'],
    }
  }

  const achados: AchadoDeAto[] = []
  const errosEstrutura: string[] = []
  const validos = opcoes.capitulosValidos ? new Set(opcoes.capitulosValidos) : undefined

  for (const [i, bloco] of blocos.entries()) {
    const num = i + 1
    if (!bloco.capitulo) {
      errosEstrutura.push(`Achado #${num} do Micro sem campo "Capítulo:".`)
      continue
    }
    if (validos && !validos.has(bloco.capitulo)) {
      errosEstrutura.push(`Achado #${num} do Micro aponta capítulo "${bloco.capitulo}", fora do recorte (${[...validos].join(', ')}).`)
      continue
    }
    if (!bloco.trecho) {
      errosEstrutura.push(`Achado #${num} (${bloco.capitulo}) do Micro sem campo "Trecho:" entre aspas.`)
      continue
    }
    if (!bloco.problema) {
      errosEstrutura.push(`Achado #${num} (${bloco.capitulo}) do Micro sem campo "Problema:".`)
      continue
    }
    const gravidade = normalizarGravidade(bloco.gravidadeBruta)
    if (!gravidade) {
      errosEstrutura.push(`Achado #${num} (${bloco.capitulo}) do Micro sem gravidade válida ("erro", "risco" ou "gosto").`)
      continue
    }
    achados.push({
      indice: num,
      capitulo: bloco.capitulo,
      trecho: bloco.trecho,
      problema: bloco.problema,
      gravidade,
      sugestao: bloco.sugestao ?? '',
    })
  }

  return { achados, errosEstrutura }
}

/** Agrupa os achados das gravidades escolhidas (padrão: somente `erro`) na ordem dos capítulos do ato/livro. */
export function agruparAchadosPorCapitulo(
  achados: readonly AchadoDeAto[],
  opcoes: { gravidades?: readonly GravidadeDeAto[]; ordemCapitulos: readonly string[] },
): Array<{ capitulo: string; achados: AchadoDeAto[] }> {
  const filtro = new Set<GravidadeDeAto>(opcoes.gravidades ?? ['erro'])
  const porCap = new Map<string, AchadoDeAto[]>()
  for (const achado of achados) {
    if (!filtro.has(achado.gravidade)) continue
    const lista = porCap.get(achado.capitulo) ?? []
    lista.push(achado)
    porCap.set(achado.capitulo, lista)
  }
  const grupos: Array<{ capitulo: string; achados: AchadoDeAto[] }> = []
  for (const cap of opcoes.ordemCapitulos) {
    const lista = porCap.get(cap)
    if (lista?.length) grupos.push({ capitulo: cap, achados: lista })
  }
  return grupos
}

/** Devolve os achados de `risco` e `gosto`, preservados para o relatório final sem aplicação automática. */
export function resumirAchadosNaoAplicados(achados: readonly AchadoDeAto[]): AchadoDeAto[] {
  return achados.filter((a) => a.gravidade === 'risco' || a.gravidade === 'gosto')
}
