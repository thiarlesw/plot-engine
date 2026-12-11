// Fechamento do livro inteiro: valida capítulos aceitos, revisões e continuidade acumulada,
// compila `manuscrito/LIVRO-COMPLETO.md` na ordem do `livro.json`, gera `RELATORIO-FINAL.md`
// com tudo o que pede decisão autoral e faz o commit final no git do livro.
import { posix } from 'node:path'
import { acumularContinuidade, type CapituloAceito, type ContinuidadeAcumulada } from './continuidade'
import {
  ARQUIVO_DE_FATOS_NOVOS,
  ehRepositorioGit,
  existe,
  gravarEComitarArquivos,
  lerContinuidade,
  lerLivro,
  lerTexto,
  marcaDeAtoRevisado,
  textoNoAceite,
} from './livro'
import { dimensoesSubdesenvolvidas, extrairAchadosDeAto, resumirAchadosNaoAplicados, type AchadoDeAto } from './parecer-de-ato'
import { contarPalavras } from './revisao'

export const ARQUIVO_LIVRO_COMPLETO = 'manuscrito/LIVRO-COMPLETO.md'
export const ARQUIVO_RELATORIO_FINAL = 'RELATORIO-FINAL.md'

export class FechamentoBloqueadoError extends Error {
  readonly bloqueios: string[]
  constructor(bloqueios: string[]) {
    super(`Fechamento bloqueado:\n${bloqueios.map((b) => `- ${b}`).join('\n')}`)
    this.name = 'FechamentoBloqueadoError'
    this.bloqueios = bloqueios
  }
}

export type StatusExtensaoCapitulo = 'na_faixa' | 'abaixo_do_minimo' | 'acima_do_maximo'

export type CapituloCompilado = {
  id: string
  order: number
  title: string
  pov?: string
  outputPath: string
  palavras: number
  faixa: { min: number; max: number }
  statusExtensao: StatusExtensaoCapitulo
}

export type RiscoOuGostoDoLivro = AchadoDeAto & { origem?: string }

export type OpcionalEmAbertoDoLivro = {
  capitulo: string
  arquivo: string
  conteudo: string
}

export type DimensaoSubdesenvolvidaDoLivro = {
  origem: string
  parecer: string
  nome: string
  justificativa: string
}

export type OpcoesFechamento = {
  riscosEGostos?: readonly AchadoDeAto[]
  avisos?: readonly string[]
  exigirRevisoesConcluidas?: boolean
}

export type ResultadoFechamento = {
  livro: string
  arquivoLivroCompleto: string
  arquivoRelatorioFinal: string
  commit: string
  totalCapitulos: number
  totalPalavras: number
  capitulos: CapituloCompilado[]
  atosRevisados: string[]
  totalRiscosEGostos: number
  totalCapitulosComOpcionais: number
  temFatosNovos: boolean
  totalAvisosExtensao: number
  totalDimensoesSubdesenvolvidas: number
}

const AVISO_EXTENSAO_RE = /extens[aã]o|palavras|m[ií]nimo|m[aá]ximo|faixa|encolheu/i
const AVISO_OPCIONAL_RE = /opcionais-em-aberto\.md|achado\(s\) opcional\(is\)/i

export type MudancaDeRevisao = { antes: string; depois: string }

const paragrafos = (texto: string) => texto.split(/\n[ \t]*\n/).map((p) => p.trim()).filter(Boolean)
const frases = (paragrafo: string) => paragrafo.split(/(?<=[.!?…])\s+/u)

/** Tira do par as frases iguais do começo e do fim: sobra só o que mudou, com a frase inteira. */
function estreitar(antes: string, depois: string): MudancaDeRevisao {
  const a = frases(antes)
  const d = frases(depois)
  let i = 0
  while (i < a.length && i < d.length && a[i] === d[i]) i++
  let j = 0
  while (j < a.length - i && j < d.length - i && a[a.length - 1 - j] === d[d.length - 1 - j]) j++
  return { antes: a.slice(i, a.length - j).join(' '), depois: d.slice(i, d.length - j).join(' ') }
}

/**
 * O que mudou entre o texto aceito de um capítulo e o texto final, parágrafo por parágrafo (maior subsequência comum),
 * reduzido às frases que mudaram. Parágrafo cortado vem com `depois` vazio; acrescentado, com `antes` vazio.
 */
export function mudancasDeRevisao(aceito: string, final: string): MudancaDeRevisao[] {
  const a = paragrafos(aceito)
  const b = paragrafos(final)
  const lcs = Array.from({ length: a.length + 1 }, () => new Array<number>(b.length + 1).fill(0))
  for (let i = a.length - 1; i >= 0; i--) {
    for (let j = b.length - 1; j >= 0; j--) lcs[i]![j] = a[i] === b[j] ? lcs[i + 1]![j + 1]! + 1 : Math.max(lcs[i + 1]![j]!, lcs[i]![j + 1]!)
  }
  const mudancas: MudancaDeRevisao[] = []
  let saiu: string[] = []
  let entrou: string[] = []
  const fechar = () => {
    const n = Math.max(saiu.length, entrou.length)
    for (let k = 0; k < n; k++) mudancas.push(estreitar(saiu[k] ?? '', entrou[k] ?? ''))
    saiu = []
    entrou = []
  }
  let i = 0
  let j = 0
  while (i < a.length || j < b.length) {
    if (i < a.length && j < b.length && a[i] === b[j]) {
      fechar()
      i++
      j++
    } else if (j >= b.length || (i < a.length && lcs[i + 1]![j]! >= lcs[i]![j + 1]!)) {
      saiu.push(a[i++]!)
    } else {
      entrou.push(b[j++]!)
    }
  }
  fechar()
  return mudancas
}

function rotuloSituacao(status: StatusExtensaoCapitulo): string {
  if (status === 'abaixo_do_minimo') return 'abaixo do mínimo'
  if (status === 'acima_do_maximo') return 'acima do máximo'
  return 'na faixa'
}

function statusExtensao(palavras: number, faixa: { min: number; max: number }): StatusExtensaoCapitulo {
  if (palavras < faixa.min) return 'abaixo_do_minimo'
  if (palavras > faixa.max) return 'acima_do_maximo'
  return 'na_faixa'
}

function compilarLivroCompleto(
  livro: string,
  capitulos: ReadonlyArray<{ id: string; title: string; texto: string }>,
): string {
  const secoes: string[] = [`# ${livro}`]
  for (const cap of capitulos) {
    const corpo = cap.texto.trim()
    if (/^#{1,2}\s+/u.test(corpo)) secoes.push(corpo)
    else secoes.push(`## ${cap.title || cap.id}\n\n${corpo}`)
  }
  return `${secoes.join('\n\n')}\n`
}

function extrairSecoesFatosNovos(conteudo: string): Array<{ capitulo: string; corpo: string }> {
  const partes = `\n${conteudo}`.split(/\n(?=## )/u).slice(1)
  const secoes: Array<{ capitulo: string; corpo: string }> = []
  for (const parte of partes) {
    const quebra = parte.indexOf('\n')
    const capitulo = (quebra < 0 ? parte.slice(3) : parte.slice(3, quebra)).trim()
    const corpo = (quebra < 0 ? '' : parte.slice(quebra + 1)).trim()
    if (capitulo && corpo) secoes.push({ capitulo, corpo })
  }
  return secoes
}

function formatarCorpoOpcionais(conteudo: string): string {
  const linhas = conteudo.trim().split(/\r?\n/u)
  const semTitulo = linhas[0]?.startsWith('# ') ? linhas.slice(1) : linhas
  const corpoLinhas = [...semTitulo]
  while (corpoLinhas[0] !== undefined && !corpoLinhas[0].trim()) corpoLinhas.shift()
  if (corpoLinhas[0]?.startsWith('O auditor apontou como opcionais')) {
    corpoLinhas.shift()
    while (corpoLinhas[0] !== undefined && !corpoLinhas[0].trim()) corpoLinhas.shift()
  }
  return corpoLinhas
    .map((l) => (l.startsWith('## ') ? `#### ${l.slice(3)}` : l))
    .join('\n')
    .trim()
}

function chaveRiscoGosto(item: Pick<AchadoDeAto, 'capitulo' | 'gravidade' | 'trecho' | 'problema'>): string {
  return `${item.capitulo}|${item.gravidade}|${item.trecho}|${item.problema}`
}

async function coletarPareceresDeAto(
  livro: string,
  origens: readonly string[],
): Promise<{
  riscosEGostos: RiscoOuGostoDoLivro[]
  dimensoesSubdesenvolvidas: DimensaoSubdesenvolvidaDoLivro[]
}> {
  const riscosEGostos: RiscoOuGostoDoLivro[] = []
  const subdesenvolvidas: DimensaoSubdesenvolvidaDoLivro[] = []

  for (const origem of origens) {
    const caminho = posix.join('pareceres', 'atos', `${origem}.md`)
    if (!(await existe(livro, caminho).catch(() => false))) continue
    const texto = await lerTexto(livro, caminho)
    const { achados } = extrairAchadosDeAto(texto)
    for (const item of resumirAchadosNaoAplicados(achados)) {
      riscosEGostos.push({ ...item, origem })
    }
    for (const dim of dimensoesSubdesenvolvidas(texto)) {
      subdesenvolvidas.push({
        origem,
        parecer: caminho,
        nome: dim.nome,
        justificativa: dim.justificativa,
      })
    }
  }

  return { riscosEGostos, dimensoesSubdesenvolvidas: subdesenvolvidas }
}

function juntarRiscosEGostos(
  doDisco: readonly RiscoOuGostoDoLivro[],
  dasOpcoes: readonly AchadoDeAto[],
): RiscoOuGostoDoLivro[] {
  const mapa = new Map<string, RiscoOuGostoDoLivro>()
  for (const item of doDisco) {
    mapa.set(chaveRiscoGosto(item), item)
  }
  for (const item of dasOpcoes) {
    if (item.gravidade !== 'risco' && item.gravidade !== 'gosto') continue
    const chave = chaveRiscoGosto(item)
    if (!mapa.has(chave)) mapa.set(chave, { ...item })
  }
  const lista = [...mapa.values()]
  lista.sort((a, b) => {
    if (a.gravidade !== b.gravidade) return a.gravidade === 'risco' ? -1 : 1
    return 0
  })
  return lista
}

function montarRelatorioFinal(args: {
  livro: string
  capitulos: readonly CapituloCompilado[]
  atosRevisados: readonly string[]
  continuidade: ContinuidadeAcumulada
  riscosEGostos: readonly RiscoOuGostoDoLivro[]
  opcionais: readonly OpcionalEmAbertoDoLivro[]
  fatosNovos: ReadonlyArray<{ capitulo: string; corpo: string }>
  avisosExtensao: readonly string[]
  dimensoesSubdesenvolvidas: readonly DimensaoSubdesenvolvidaDoLivro[]
  outrosAvisos: readonly string[]
  mudancasDeRevisao: ReadonlyArray<{ capitulo: string; mudancas: MudancaDeRevisao[] }>
}): string {
  const totalPalavras = args.capitulos.reduce((soma, c) => soma + c.palavras, 0)
  const compromissosPendentes = args.continuidade.commitments.filter((c) => c.status === 'open' || c.status === 'moved')

  const linhas: string[] = [
    `# Relatório final: ${args.livro}`,
    '',
    'Este relatório reúne o resultado compilado do livro e todos os pontos que exigem decisão editorial do autor.',
    '',
    '## Visão geral',
    '',
    `- **Manuscrito compilado:** \`${ARQUIVO_LIVRO_COMPLETO}\``,
    `- **Capítulos compilados:** ${args.capitulos.length}`,
    `- **Total de palavras:** ${totalPalavras}`,
    `- **Revisões concluídas:** ${args.atosRevisados.length ? args.atosRevisados.join(', ') : 'nenhuma'}`,
    `- **Capítulos que as revisões mudaram depois do aceite:** ${args.mudancasDeRevisao.length}`,
    `- **Riscos e gostos em aberto:** ${args.riscosEGostos.length}`,
    `- **Capítulos com opcionais em aberto:** ${args.opcionais.length}`,
    `- **Capítulos com fatos novos fora do CANON:** ${args.fatosNovos.length}`,
    `- **Avisos de extensão:** ${args.avisosExtensao.length}`,
    `- **Dimensões subdesenvolvidas:** ${args.dimensoesSubdesenvolvidas.length}`,
    '',
    '### Capítulos compilados',
    '',
    '| Ordem | ID | Título | Narrador | Palavras | Faixa | Situação | Arquivo |',
    '|---:|---|---|---|---:|---|---|---|',
  ]

  for (const cap of args.capitulos) {
    linhas.push(
      `| ${cap.order} | ${cap.id} | ${cap.title || '-'} | ${cap.pov || '-'} | ${cap.palavras} | ${cap.faixa.min}–${cap.faixa.max} | ${rotuloSituacao(cap.statusExtensao)} | \`${cap.outputPath}\` |`,
    )
  }
  linhas.push(`| — | **Total** | — | — | **${totalPalavras}** | — | — | \`${ARQUIVO_LIVRO_COMPLETO}\` |`)

  linhas.push(
    '',
    '### Continuidade acumulada',
    '',
    `- **Fatos ativos:** ${args.continuidade.facts.length}`,
    `- **Fios abertos:** ${args.continuidade.openThreads.length}`,
    `- **Fios fechados:** ${args.continuidade.closedThreads.length}`,
    `- **Compromissos pendentes:** ${compromissosPendentes.length}`,
  )
  if (args.continuidade.openThreads.length) {
    linhas.push('', '**Fios ainda abertos:**')
    for (const fio of args.continuidade.openThreads) {
      linhas.push(`- **${fio.id}** (${fio.status}, origem ${fio.origin.chapterId}): ${fio.description}`)
    }
  }
  if (compromissosPendentes.length) {
    linhas.push('', '**Compromissos pendentes:**')
    for (const c of compromissosPendentes) {
      linhas.push(`- **${c.id}** (${c.status}, ${c.chapterId}): ${c.quem} — ${c.oque} (${c.quando}, ${c.onde})`)
    }
  }

  linhas.push('', '## O que as revisões mudaram no texto aceito', '')
  if (!args.mudancasDeRevisao.length) {
    linhas.push('As revisões de ato e do livro não mudaram nenhum capítulo depois do aceite.')
  } else {
    linhas.push(
      'Cada frase que uma revisão de ato ou do livro trocou, cortou ou acrescentou depois do aceite do capítulo. A revisão lê o ' +
        'ato, não o livro inteiro: confira se a troca não contradiz outro capítulo e se não explica o que a cena deixava implícito.',
      '',
    )
    for (const { capitulo, mudancas } of args.mudancasDeRevisao) {
      linhas.push(`### ${capitulo}`, '')
      for (const m of mudancas) {
        if (!m.depois) linhas.push(`- **Cortado:** "${m.antes}"`)
        else if (!m.antes) linhas.push(`- **Acrescentado:** "${m.depois}"`)
        else linhas.push(`- **Antes:** "${m.antes}"`, `  **Depois:** "${m.depois}"`)
      }
      linhas.push('')
    }
    if (linhas[linhas.length - 1] === '') linhas.pop()
  }

  linhas.push('', '## Riscos e gostos das revisões de ato e do livro', '')
  if (!args.riscosEGostos.length) {
    linhas.push('Nenhum item de risco ou gosto registrado nas revisões.')
  } else {
    for (const [idx, item] of args.riscosEGostos.entries()) {
      const origem = item.origem ? (item.origem === 'livro' ? 'revisão final do livro' : `ato ${item.origem}`) : 'revisão'
      linhas.push(`### ${idx + 1}. [${item.gravidade}] ${item.capitulo} (${origem})`, '')
      linhas.push(`- **Trecho:** "${item.trecho}"`)
      linhas.push(`- **Problema:** ${item.problema}`)
      if (item.sugestao) linhas.push(`- **Sugestão:** ${item.sugestao}`)
      linhas.push('')
    }
    if (linhas[linhas.length - 1] === '') linhas.pop()
  }

  linhas.push('', '## Opcionais em aberto', '')
  if (!args.opcionais.length) {
    linhas.push('Nenhum achado opcional em aberto.')
  } else {
    for (const item of args.opcionais) {
      linhas.push(`### ${item.capitulo} (\`${item.arquivo}\`)`, '')
      linhas.push(formatarCorpoOpcionais(item.conteudo))
      linhas.push('')
    }
    if (linhas[linhas.length - 1] === '') linhas.pop()
  }

  linhas.push('', '## Fatos novos fora do CANON', '')
  if (!args.fatosNovos.length) {
    linhas.push('Nenhum fato novo fora do CANON registrado.')
  } else {
    linhas.push(
      `O registrador da memória encontrou estes fatos no texto aceito e fora do \`CANON.md\` (fonte: \`${ARQUIVO_DE_FATOS_NOVOS}\`). Decida o que vai para o \`CANON.md\` e o que sai do texto.`,
      '',
    )
    for (const sec of args.fatosNovos) {
      linhas.push(`### ${sec.capitulo}`, '', sec.corpo, '')
    }
    if (linhas[linhas.length - 1] === '') linhas.pop()
  }

  linhas.push('', '## Avisos de extensão', '')
  if (!args.avisosExtensao.length) {
    linhas.push('Todos os capítulos ficaram dentro da faixa nominal de palavras.')
  } else {
    for (const aviso of args.avisosExtensao) linhas.push(`- ${aviso}`)
  }

  linhas.push('', '## Dimensões subdesenvolvidas', '')
  if (!args.dimensoesSubdesenvolvidas.length) {
    linhas.push('Nenhuma dimensão subdesenvolvida nos pareceres finais de ato e do livro.')
  } else {
    for (const dim of args.dimensoesSubdesenvolvidas) {
      const rotuloOrigem = dim.origem === 'livro' ? 'livro inteiro' : `ato ${dim.origem}`
      linhas.push(`- **${dim.nome}** (${rotuloOrigem}, \`${dim.parecer}\`): ${dim.justificativa}`)
    }
  }

  if (args.outrosAvisos.length) {
    linhas.push('', '## Outros avisos da esteira', '')
    for (const aviso of args.outrosAvisos) linhas.push(`- ${aviso}`)
  }

  return `${linhas.join('\n')}\n`
}

/**
 * Valida capítulos, revisões concluídas e continuidade acumulada; compila `manuscrito/LIVRO-COMPLETO.md`,
 * gera `RELATORIO-FINAL.md` e grava ambos no git do livro em um commit final idempotente.
 */
export async function fecharLivro(livro: string, opcoes: OpcoesFechamento = {}): Promise<ResultadoFechamento> {
  const bloqueios: string[] = []

  let definicao: Awaited<ReturnType<typeof lerLivro>>
  try {
    definicao = await lerLivro(livro)
  } catch (erro) {
    const e = erro as NodeJS.ErrnoException
    if (e.code === 'ENOENT' || e.code === 'ENOTDIR') throw new FechamentoBloqueadoError([`O livro "${livro}" não tem livro.json.`])
    if (erro instanceof SyntaxError || e.name === 'ZodError') throw new FechamentoBloqueadoError([`O livro.json de "${livro}" não é válido: ${e.message}`])
    throw erro
  }

  if (!(await ehRepositorioGit(livro))) {
    bloqueios.push(`A pasta do livro "${livro}" não é um repositório git.`)
  }

  const textosLidos: Array<{ id: string; order: number; title: string; pov?: string; outputPath: string; faixa: { min: number; max: number }; texto: string }> = []
  for (const cap of definicao.capitulos) {
    const temArquivo = await existe(livro, cap.outputPath).catch(() => false)
    if (!temArquivo) {
      bloqueios.push(`Capítulo ${cap.id} não foi aceito (manuscrito ausente em ${cap.outputPath}).`)
      continue
    }
    const texto = await lerTexto(livro, cap.outputPath)
    if (!texto.trim()) {
      bloqueios.push(`Capítulo ${cap.id} está vazio em ${cap.outputPath}.`)
      continue
    }
    textosLidos.push({
      id: cap.id,
      order: cap.order,
      title: cap.title,
      ...(cap.pov ? { pov: cap.pov } : {}),
      outputPath: cap.outputPath,
      faixa: cap.wordRange,
      texto,
    })
  }

  const origensRevisoes = [...definicao.atos.map((a) => a.id), 'livro']
  const atosRevisados: string[] = []
  if (opcoes.exigirRevisoesConcluidas !== false) {
    for (const ato of definicao.atos) {
      if (await existe(livro, marcaDeAtoRevisado(ato.id)).catch(() => false)) atosRevisados.push(ato.id)
      else bloqueios.push(`Revisão do ato "${ato.id}" não foi concluída (falta ${marcaDeAtoRevisado(ato.id)}).`)
    }
    if (await existe(livro, marcaDeAtoRevisado('livro')).catch(() => false)) atosRevisados.push('livro')
    else bloqueios.push(`Revisão final do livro inteiro não foi concluída (falta ${marcaDeAtoRevisado('livro')}).`)
  } else {
    for (const origem of origensRevisoes) {
      if (await existe(livro, marcaDeAtoRevisado(origem)).catch(() => false)) atosRevisados.push(origem)
    }
  }

  const avisosInternos: string[] = []
  let continuidadeAcumulada: ContinuidadeAcumulada = {
    throughChapterOrder: 0,
    facts: [],
    openThreads: [],
    closedThreads: [],
    commitments: [],
  }
  try {
    const entradas: CapituloAceito[] = await lerContinuidade(livro)
    const idsLivro = new Set(definicao.capitulos.map((c) => c.id))
    const entradasDoLivro = entradas.filter((e) => idsLivro.has(e.chapterId))
    continuidadeAcumulada = acumularContinuidade(entradasDoLivro)
    const idsContinuidade = new Set(entradasDoLivro.map((e) => e.chapterId))
    for (const cap of definicao.capitulos) {
      if (!idsContinuidade.has(cap.id)) {
        avisosInternos.push(`Capítulo ${cap.id} tem manuscrito aceito em ${cap.outputPath}, mas não tem entrada em continuidade.json.`)
      }
    }
  } catch (erro) {
    bloqueios.push(`Continuidade inválida em continuidade.json: ${erro instanceof Error ? erro.message : String(erro)}`)
  }

  if (bloqueios.length) throw new FechamentoBloqueadoError(bloqueios)

  const capitulosCompilados: CapituloCompilado[] = textosLidos.map((c) => {
    const palavras = contarPalavras(c.texto)
    return {
      id: c.id,
      order: c.order,
      title: c.title,
      ...(c.pov ? { pov: c.pov } : {}),
      outputPath: c.outputPath,
      palavras,
      faixa: c.faixa,
      statusExtensao: statusExtensao(palavras, c.faixa),
    }
  })

  const livroCompleto = compilarLivroCompleto(livro, textosLidos)

  // Inclui o parecer do segundo leitor (`<ato>-segundo-leitor.md`) de cada ato; o que não existe, `coletarPareceresDeAto` pula.
  const pareceres = await coletarPareceresDeAto(livro, origensRevisoes.flatMap((o) => [o, `${o}-segundo-leitor`]))
  const riscosEGostos = juntarRiscosEGostos(pareceres.riscosEGostos, opcoes.riscosEGostos ?? [])

  const opcionais: OpcionalEmAbertoDoLivro[] = []
  for (const cap of definicao.capitulos) {
    const caminho = posix.join('pareceres', cap.id, 'opcionais-em-aberto.md')
    if (await existe(livro, caminho).catch(() => false)) {
      const conteudo = await lerTexto(livro, caminho)
      if (conteudo.trim()) opcionais.push({ capitulo: cap.id, arquivo: caminho, conteudo })
    }
  }

  let fatosNovos: Array<{ capitulo: string; corpo: string }> = []
  if (await existe(livro, ARQUIVO_DE_FATOS_NOVOS).catch(() => false)) {
    fatosNovos = extrairSecoesFatosNovos(await lerTexto(livro, ARQUIVO_DE_FATOS_NOVOS))
  }

  const avisosExtensao: string[] = []
  const capsComAvisoDireto = new Set<string>()
  for (const cap of capitulosCompilados) {
    if (cap.statusExtensao === 'abaixo_do_minimo') {
      capsComAvisoDireto.add(cap.id)
      avisosExtensao.push(`Capítulo ${cap.id}: ${cap.palavras} palavras, abaixo do mínimo nominal de ${cap.faixa.min} (faixa ${cap.faixa.min}–${cap.faixa.max}).`)
    } else if (cap.statusExtensao === 'acima_do_maximo') {
      capsComAvisoDireto.add(cap.id)
      avisosExtensao.push(`Capítulo ${cap.id}: ${cap.palavras} palavras, acima do máximo nominal de ${cap.faixa.max} (faixa ${cap.faixa.min}–${cap.faixa.max}).`)
    }
  }
  const avisosVistos = new Set(avisosExtensao)
  const outrosAvisos: string[] = []
  for (const aviso of [...(opcoes.avisos ?? []), ...avisosInternos]) {
    if (AVISO_OPCIONAL_RE.test(aviso)) continue
    if (AVISO_EXTENSAO_RE.test(aviso)) {
      const jaCobertoPorCap = [...capsComAvisoDireto].some((id) => aviso.includes(id) && /abaixo do mínimo|acima do máximo/i.test(aviso))
      if (!jaCobertoPorCap && !avisosVistos.has(aviso)) {
        avisosVistos.add(aviso)
        avisosExtensao.push(aviso)
      }
      continue
    }
    if (!outrosAvisos.includes(aviso)) outrosAvisos.push(aviso)
  }

  const mudancas: Array<{ capitulo: string; mudancas: MudancaDeRevisao[] }> = []
  for (const cap of textosLidos) {
    const aceito = await textoNoAceite(livro, cap.id, cap.outputPath)
    if (aceito === undefined) continue
    const lista = mudancasDeRevisao(aceito, cap.texto)
    if (lista.length) mudancas.push({ capitulo: cap.id, mudancas: lista })
  }

  const relatorioFinal = montarRelatorioFinal({
    mudancasDeRevisao: mudancas,
    livro,
    capitulos: capitulosCompilados,
    atosRevisados,
    continuidade: continuidadeAcumulada,
    riscosEGostos,
    opcionais,
    fatosNovos,
    avisosExtensao,
    dimensoesSubdesenvolvidas: pareceres.dimensoesSubdesenvolvidas,
    outrosAvisos,
  })

  const { commit } = await gravarEComitarArquivos(
    livro,
    [
      { caminho: ARQUIVO_LIVRO_COMPLETO, conteudo: livroCompleto },
      { caminho: ARQUIVO_RELATORIO_FINAL, conteudo: relatorioFinal },
    ],
    `Fecha o livro ${livro}: compila manuscrito completo e relatório final`,
  )

  return {
    livro,
    arquivoLivroCompleto: ARQUIVO_LIVRO_COMPLETO,
    arquivoRelatorioFinal: ARQUIVO_RELATORIO_FINAL,
    commit,
    totalCapitulos: capitulosCompilados.length,
    totalPalavras: capitulosCompilados.reduce((soma, c) => soma + c.palavras, 0),
    capitulos: capitulosCompilados,
    atosRevisados,
    totalRiscosEGostos: riscosEGostos.length,
    totalCapitulosComOpcionais: opcionais.length,
    temFatosNovos: fatosNovos.length > 0,
    totalAvisosExtensao: avisosExtensao.length,
    totalDimensoesSubdesenvolvidas: pareceres.dimensoesSubdesenvolvidas.length,
  }
}
