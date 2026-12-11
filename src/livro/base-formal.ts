// Regras do estúdio: sem ponto e vírgula; dois-pontos só entre dígitos ou em citação Markdown (documento ficcional);
// sem travessão de inciso na narração; fala com travessão em pt-BR.
// O motor não corrige: lista as ocorrências para o auditor apontar como required e trava o aceite automático.

import { buildChangedSpans } from './trechos'

export type OcorrenciaFormal = { regra: 'ponto_e_virgula' | 'dois_pontos' | 'travessao_narrativo' | 'marcador_de_fala'; linha: number; trecho: string }

/**
 * Quais proibições valem neste livro, declaradas no `livro.json` (`baseFormal`, opcional):
 * o padrão sem declaração é proibir os dois, como o motor sempre fez.
 */
export type ConfigBaseFormal = { pontoEVirgula: boolean; travessaoInciso: boolean }
export const CONFIG_BASE_FORMAL_PADRAO: ConfigBaseFormal = { pontoEVirgula: true, travessaoInciso: true }
const MENSAGEM: Record<OcorrenciaFormal['regra'], string> = {
  ponto_e_virgula: 'ponto e vírgula, proibido pela configuração do livro',
  dois_pontos: 'dois-pontos fora de dígitos (9:23) e fora de citação Markdown (linha com >)',
  travessao_narrativo: 'travessão de inciso na narração',
  marcador_de_fala: 'marcador de fala fora da convenção do idioma',
}

/**
 * Com `base` (o texto da auditoria anterior), confere só as linhas que mudaram desde ela, como o Bun na entrega da revisão
 * (`changedProseLines`): o que já estava no texto auditado foi apontado lá.
 */
export function conferirBaseFormal(texto: string, idioma = 'pt-BR', base?: string, config: ConfigBaseFormal = CONFIG_BASE_FORMAL_PADRAO): OcorrenciaFormal[] {
  const ocorrencias: OcorrenciaFormal[] = []
  const ingles = idioma === 'en-US'
  const linhas = texto.replace(/\r\n?/g, '\n').split('\n')
  const alteradas = base === undefined ? undefined : linhasAlteradas(base, texto)
  linhas.forEach((linha, i) => {
    const t = linha.trim()
    if (!t) return
    if (alteradas && !alteradas.has(i + 1)) return
    if (/^#{1,6}\s/.test(t) || /^(\*\s*){3,}$/.test(t) || /^-{3,}$/.test(t)) return
    const trecho = t.slice(0, 80)
    const n = i + 1
    if (config.pontoEVirgula && t.includes(';')) ocorrencias.push({ regra: 'ponto_e_virgula', linha: n, trecho })
    const documental = /^ {0,3}>/.test(linha)
    if (!documental && /(?<!\p{Nd}):|:(?!\p{Nd})/u.test(t)) ocorrencias.push({ regra: 'dois_pontos', linha: n, trecho })
    const falaComTravessao = t.startsWith('—')
    if (/^--\s*\S/.test(t) || (ingles && falaComTravessao)) ocorrencias.push({ regra: 'marcador_de_fala', linha: n, trecho })
    const ehFala = ingles ? /^["“]/.test(t) : falaComTravessao
    if (config.travessaoInciso && (!ehFala || ingles)) {
      const narracao = ingles ? t.replace(/"[^"\n]*"|“[^”\n]*”|^(?:"[^"\n]*|“[^”\n]*)$/g, ' ') : t
      if (/(?:\s[—–]\s|\p{L}[—–]\p{L})/u.test(narracao)) ocorrencias.push({ regra: 'travessao_narrativo', linha: n, trecho })
    }
  })
  return ocorrencias
}

/** Linhas (base 1) do texto novo que mudaram desde `base`. */
function linhasAlteradas(base: string, texto: string): Set<number> {
  const linhas = new Set<number>()
  for (const { candidateLines } of buildChangedSpans(base, texto)) {
    for (let n = candidateLines.start; n < candidateLines.endExclusive; n++) linhas.add(n)
  }
  return linhas
}

/**
 * Guarda de preservação da correção formal do escritor. No Bun o escritor corrigia o arquivo com Edit (entrega.js:38-67,
 * "corrija com Edit"), e o resto do capítulo ficava como estava; aqui ele devolve o capítulo inteiro, então o motor confere
 * que a resposta é o mesmo capítulo com só as linhas apontadas trocadas. Segunda auditoria contra o Bun, achado 1: a
 * resposta só com o parágrafo corrigido reduzia as ocorrências e apagava o capítulo. Devolve o motivo da recusa, ou
 * `undefined` quando a correção vale.
 */
export function conferirCorrecaoFormal(original: string, corrigido: string, ocorrencias: readonly OcorrenciaFormal[]): string | undefined {
  const apontadas = new Set(ocorrencias.map((o) => o.linha))
  const palavras = (t: string) => t.split(/\s+/u).filter(Boolean).length
  // Espaço no fim da linha e quebras no fim do texto variam entre respostas da CLI e não mudam o capítulo; tirá-los não
  // mexe na numeração das linhas, que é a das ocorrências.
  const normalizar = (t: string) => t.replace(/\r\n?/g, '\n').replace(/[ \t]+$/gmu, '').replace(/\s+$/u, '')
  for (const trecho of buildChangedSpans(normalizar(original), normalizar(corrigido))) {
    const { start, endExclusive } = trecho.baseLines
    if (start === endExclusive) return `a resposta acrescentou texto novo antes da linha ${start}, fora das linhas apontadas`
    for (let n = start; n < endExclusive; n++) {
      if (!apontadas.has(n)) return `a resposta mudou ou apagou a linha ${n}, que não tinha violação; devolva o capítulo inteiro, com só as linhas apontadas corrigidas`
    }
    if (!trecho.after.trim()) return `a resposta apagou a linha ${start} em vez de corrigi-la`
    const antes = palavras(trecho.before)
    if (Math.abs(palavras(trecho.after) - antes) > Math.max(10, antes / 2)) {
      return `a resposta reescreveu a linha ${start} (de ${antes} para ${palavras(trecho.after)} palavras) em vez de corrigir só a pontuação`
    }
  }
  return undefined
}

/** Idioma do livro como o dossiê o declara (`Idioma do livro: pt-BR`, montarDossie); `pt-BR` quando falta. */
export function idiomaDoDossie(dossie: string): string {
  return /^Idioma do livro: (\S+)$/m.exec(dossie)?.[1] ?? 'pt-BR'
}

/**
 * Configuração da base formal como o dossiê a declara (`Base formal do livro: …`, montarDossie, a partir do
 * `livro.json`): linha ausente vale o padrão (proibir ponto e vírgula e travessão de inciso).
 */
export function configBaseFormalDoDossie(dossie: string): ConfigBaseFormal {
  const linha = /^Base formal do livro: (.+)$/mu.exec(dossie)?.[1] ?? ''
  return {
    pontoEVirgula: !/ponto e vírgula permitido/u.test(linha),
    travessaoInciso: !/travessão de inciso permitido/u.test(linha),
  }
}

/** Linha do cabeçalho do dossiê com a configuração do livro, para `montarDossie` escrever a partir do `livro.json`. */
export function linhaConfigBaseFormal(config: ConfigBaseFormal): string {
  return `Base formal do livro: ponto e vírgula ${config.pontoEVirgula ? 'proibido' : 'permitido'}, travessão de inciso ${config.travessaoInciso ? 'proibido' : 'permitido'}.`
}

/** Conferência com idioma e configuração lidos do dossiê, para quem só tem o texto do dossiê na mão. */
export function conferirBaseFormalDoDossie(texto: string, dossie: string, base?: string): OcorrenciaFormal[] {
  return conferirBaseFormal(texto, idiomaDoDossie(dossie), base, configBaseFormalDoDossie(dossie))
}

/** Linhas de ocorrência, como o Bun as lista ao escritor (entrega.js:63-65: `L<linha> [regra]: "trecho"`), até 15. */
export function listaDeOcorrencias(ocorrencias: OcorrenciaFormal[]): string {
  return ocorrencias.slice(0, 15).map((o) => `- Linha ${o.linha} (${MENSAGEM[o.regra]}): "${o.trecho}"`).join('\n')
}

/** Seção para o pedido do auditor: as ocorrências viram achados required (o revisor corrige). Vazio quando não há. */
export function secaoBaseFormal(ocorrencias: OcorrenciaFormal[]): string {
  if (ocorrencias.length === 0) return ''
  const itens = ocorrencias.slice(0, 30).map((o) => `- Linha ${o.linha} (${MENSAGEM[o.regra]}): "${o.trecho}"`)
  return `\n\n# Conferência mecânica da base formal (motor)\n\nO motor achou estas violações da base formal. Aponte cada uma como required, com o trecho exato do candidato:\n${itens.join('\n')}`
}
