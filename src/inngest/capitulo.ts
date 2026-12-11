// Workflow completo do capítulo no Inngest (Decisão B: sem espera longa no Inngest e sem Redis).
import { randomUUID } from 'node:crypto'
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { pastaDeDados } from '../config'
import { secaoExemplosProsa } from '../livro/exemplos-prosa'
import { TENTATIVAS_POR_STEP } from './repeticao'
import { eventType } from 'inngest'
import { z } from 'zod'
import { conferirBaseFormal, conferirBaseFormalDoDossie, conferirCorrecaoFormal, configBaseFormalDoDossie, idiomaDoDossie, listaDeOcorrencias, type ConfigBaseFormal } from '../livro/base-formal'
import { chamarTextoBruto, removerCercaExterna } from '../livro/chamada'
import { conferirPlano } from '../livro/conferencia'
import { separarCamadaZero } from '../livro/camada-zero'
import { conferirEcos, separarEcos, type EcosDoEscritor } from '../livro/ecos-declarados'
import { acumularContinuidade } from '../livro/continuidade'
import {
  aceitosAnteriores,
  capituloAceitoSchema,
  gravarOpcionaisEmAberto,
  arquivarArtefatosSoltos,
  gravarParecer,
  gravarRascunho,
  capituloDeCalibracao,
  gravarRascunhoIntimidade,
  gravarRascunhoReescrita,
  gravarFatosNovos,
  lerCopiaAutoral,
  lerTexto,
  montarDossie,
  montarIndiceAgente,
  pastaDoLivro,
  settingsEscritorAgente,
  promover as promoverNoLivro,
  revisoesPendentes,
} from '../livro/livro'
import { type Achado, type Parecer, type ParecerFactual, type ParecerVoz, fundirPareceres, normalizarPrefixoAchados, parecerFactualSchema, parecerVozSchema, trechoDoAchado } from '../livro/parecer'
import {
  pedidoAuditorFactual,
  pedidoAuditorVoz,
  dossieParaEscritor,
  pedidoEscritorAgente,
  pedidoBaseFormalAgente,
  pedidoExpansaoAgente,
  pedidoReescritaAgente,
  pedidoBaseFormalUnica,
  pedidoEscritorUnica,
  pedidoExpansaoUnica,
  pedidoReescritaUnica,
  pedidoIntimidade,
  pedidoIntimidadeAgente,
  pedidoIntimidadeAgenteComErro,
  pedidoIntimidadeComErro,
  pedidoRevisor,
} from '../livro/pedidos'
import { aplicarRevisaoPura, contarPalavras, idsCobertosPelaRevisao, revisaoSchema } from '../livro/revisao'
import { buildChangedSpans, vincularFindingsAosTrechos } from '../livro/trechos'
import { rebaixarNovosForaDosTrechos, validarParecerFactual, validarParecerVoz } from '../livro/validacao'
import { papelDoRevisor } from '../livro/correcao-pequena'
import { erroDeSessaoAusente, ProviderRefusalError } from '../models/cli-model'
import { invalidarRecibo, procurarRecibo } from '../recibo'
import { chamarEstruturadoInngest, comCancelamentoDaRun as comCancelamentoGenerico, loggerInngest } from './chamada-estruturada'
import { passoPago } from './espera-de-cota'
import { gravarDossieDaRun, lerDossieDaRun, type DossieDaRun } from './dossie-da-run'
import { registrarContinuidade, type RegistroDeContinuidade } from './registro-de-continuidade'
import { lerDecisao } from './espera-decisao'
import { montarEventoAvancarLivro, notificarEsteiraLivroSePertence } from './eventos-livro'
import {
  ExecucaoInterrompidaError,
  exigirDonaAtiva,
  marcarConcluido,
  marcarEsperandoAutor,
  marcarFalhou,
  obterRunLocal,
  reivindicarExecucao,
  salvarCheckpoint,
} from './runs'

export const TETO_RODADAS = 2
/** Rodadas cirúrgicas extras no modo autônomo quando só resta regressão pontual da revisão (vai para revisor-forte). */
export const TETO_RODADAS_CIRURGICO = 4
export const TETO_REESCRITAS = 2
/**
 * Expansões de texto aprovado e curto (não contam no teto de reescritas do zero). Duas: no beta (P07, 09/12/2026) uma
 * expansão deixou o texto 23 palavras abaixo do mínimo e o capítulo parou para o autor por uma questão mecânica.
 */
export const TETO_EXPANSOES = 2
export const TETO_PASSOS_CAPITULO = 900
export const TOLERANCIA_MAXIMO_AUTONOMO = 1.4
/** Mínimo firme (decisão do autor, 09/12/2026): abaixo do mínimo nominal nunca aceita; volta para desenvolver cena. */
export const TOLERANCIA_MINIMO_AUTONOMO = 1.0
/** Correções da base formal pedidas ao escritor antes da auditoria (o Bun dava até 3 tentativas na entrega, entrega.js:34-35). */
export const TENTATIVAS_BASE_FORMAL = 2

export function minimoAceitoAutonomo(min: number): number {
  return Math.floor(min * TOLERANCIA_MINIMO_AUTONOMO)
}

export function maximoAceitoAutonomo(max: number): number {
  return Math.ceil(max * TOLERANCIA_MAXIMO_AUTONOMO)
}

/**
 * Quanto o pedido sugere ao escritor (decisão do autor, 09/12/2026: pedir acima do que se quer, porque expansão é retrabalho).
 * Medido no beta do Livro de ensaio (P02–P05): o escritor entrega 83–93% do número sugerido e o revisor corta mais 2–6%. Com a
 * sugestão em 1,3 × o mínimo, o texto chega ao mínimo depois da revisão sem expansão; nunca abaixo do máximo da faixa.
 */
export const FOLGA_DO_PEDIDO_SOBRE_O_MINIMO = 1.3

export function tamanhoPedidoAoEscritor(faixa: { min: number; max: number }): number {
  return Math.max(faixa.max, Math.ceil((faixa.min * FOLGA_DO_PEDIDO_SOBRE_O_MINIMO) / 100) * 100)
}

export type ModoCapitulo = 'supervisionado' | 'autonomo'

const identificador = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]*$/)

export const eventoExecutarCapitulo = eventType('plot/capitulo.executar', {
  schema: z.object({
    sessaoId: z.string().min(1),
    livro: identificador,
    capitulo: identificador,
    modo: z.enum(['supervisionado', 'autonomo']).optional(),
    soEscrita: z.boolean().optional(),
    esforcoEscritor: z.enum(['medium', 'high']).optional(),
    formaEscritor: z.enum(['agente', 'unica']).optional(),
    livroSessaoId: z.string().min(1).optional(),
    invocadoPorLivro: z.boolean().optional(),
    origem: z.enum(['inicio', 'decisao', 'retomar', 'continuacao']).optional(),
    parte: z.number().int().min(0).optional(),
    chaveSingleton: z.string().optional(),
    tetoPassos: z.number().int().min(4).optional(),
  }),
})

export const eventoCancelarCapitulo = eventType('plot/capitulo.cancelar', {
  schema: z.object({
    sessaoId: z.string().min(1),
  }),
})

function comCancelamentoDaRun<T>(
  sessaoId: string,
  livro: string,
  inngestRunId: string,
  fn: (abortSignal: AbortSignal) => Promise<T>,
): Promise<T> {
  return comCancelamentoGenerico(sessaoId, livro, 'capitulo', inngestRunId, fn)
}

type Pendencia = {
  id: string
  problema: string
  trecho: string
  motivo: string
}

type Carta = {
  texto: string
  rodada: number
  noCiclo: number
  nota?: string
  parecer: Parecer | null
  pendencias: Pendencia[]
  alteradoDepoisDoParecer: boolean
  arquivos: string[]
  trechosAlterados?: Array<{ spanId: string; before: string; after: string }>
  auditado?: string
  semEdicao?: boolean
  decisao?: 'aceitar' | 'nova-rodada' | 'descartar' | 'editar'
  /** Ecos que o escritor declarou nesta escrita, com a conferência do motor (livro/ecos-declarados.ts). */
  ecos?: EcosDoEscritor
  /** Resumo das rodadas do ciclo atual de revisão, para evitar repetir ou desfazer edições anteriores. */
  historicoCiclo?: string[]
  /** Caminhos imutáveis dos artefatos em disco para hidratar checkpoints enxutos entre steps do Inngest. */
  arquivoTexto?: string
  arquivoAuditado?: string
  arquivoParecer?: string
}

export type EsperaDoAutor = {
  capitulo: string
  veredito: 'pass' | 'revise' | 'blocked'
  rodada: number
  pendencias: Pendencia[]
  palavras: number
  faixa: { min: number; max: number }
  dentroDaFaixa: boolean
  textoAlteradoDepoisDoParecer: boolean
  avisosDoPlano: string[]
  reescritas?: number
}

export type ResultadoDoCapitulo = {
  decisao: 'aceitar' | 'descartar' | 'bloqueado' | 'editar' | 'so_escrita'
  palavras: number
  commit?: string
  arquivo?: string
  bloqueios?: string[]
  avisos?: string[]
  revisaoPendente?: string[]
  promovidoAutomaticamente?: boolean
  reescritas?: number
  /** Achados opcionais do auditor cujo trecho ainda está no texto aceito (gravados em pareceres/<cap>/opcionais-em-aberto.md). */
  opcionaisEmAberto?: number
}

type FaseCapitulo = 'inicio' | 'escrita' | 'reescrita' | 'intimidade' | 'ciclo' | 'esperando_autor' | 'decisao' | 'concluido'
type FaseCiclo = 'auditar_inicial' | 'revisar' | 'reauditar'

type PayloadCapitulo = {
  livro: string
  capitulo: string
  modo?: ModoCapitulo
  soEscrita?: boolean
  esforcoEscritor?: 'medium' | 'high'
  formaEscritor?: 'agente' | 'unica'
  livroSessaoId?: string
  invocadoPorLivro?: boolean
  reescritas?: number
  diagnosticoReescrita?: string
  /** 'expansao': texto aprovado e curto, desenvolvido pelo escritor; ausente: reescrita limpa do zero. */
  modoReescrita?: 'expansao'
  expansoes?: number
  sessaoEscritor?: string
  fase: FaseCapitulo
  faseCiclo?: FaseCiclo
  avisos: string[]
  /** Só em run antiga: o dossiê e os aceitos agora ficam em `plot_dossies` (dossie-da-run.ts), fora do estado do Inngest. */
  dossie?: string
  faixa?: { min: number; max: number }
  aceitos?: Array<z.infer<typeof capituloAceitoSchema>>
  /** O dossiê desta run está em `plot_dossies`. */
  dossieGravado?: boolean
  ordem?: number
  cenas?: string[]
  intimate?: boolean
  carta?: Carta
  espera?: EsperaDoAutor
  resultado?: ResultadoDoCapitulo
  erro?: string
}

function tetoDePassos(override?: number): number {
  if (override !== undefined) return override
  const env = Number(process.env.PLOT_TETO_PASSOS_RUN)
  return Number.isFinite(env) && env >= 4 ? env : TETO_PASSOS_CAPITULO
}

function unir(arquivos: string[] | undefined, novo: string | undefined): string[] {
  return [...new Set([...(arquivos ?? []), ...(novo ? [novo] : [])])]
}

/** Confere os ecos declarados contra os capítulos aceitos anteriores (porte de ecos.js do Bun). Sem declaração, nada. */
async function ecosConferidos(livro: string, capitulo: string, ecos: EcosDoEscritor | undefined): Promise<EcosDoEscritor | undefined> {
  if (!ecos) return undefined
  const problemas = conferirEcos(ecos.declarados, await aceitosAnteriores(livro, capitulo))
  return { declarados: ecos.declarados, problemas: [...ecos.problemas, ...problemas] }
}

function tentarBloqueios(texto: string): string[] | undefined {
  if (!texto.trimStart().startsWith('{')) return undefined
  try {
    const valor = z.object({ blockers: z.array(z.string()) }).safeParse(JSON.parse(texto))
    return valor.success ? valor.data.blockers : undefined
  } catch {
    return undefined
  }
}

type ValidacaoIntimidade = { ok: true } | { ok: false; retry: boolean; motivo: string }

/**
 * Trava da resposta da intimidade. O teto é o mesmo do aceite autônomo (`maximoAceitoAutonomo`): com o máximo nominal,
 * um texto que o aceite tolera nunca passava aqui. A base formal confere só as linhas que a intimidade mudou, como o Bun
 * na entrega da etapa íntima (preconferirProsa com a base, entrega.js:38-67).
 */
export function validarIntimidade(texto: string, original: string, maximo: number, idioma: string, config?: ConfigBaseFormal): ValidacaoIntimidade {
  const bloqueios = tentarBloqueios(texto)
  if (bloqueios) return { ok: false, retry: false, motivo: `o agente devolveu blockers: ${bloqueios.join('; ') || 'sem motivo'}` }
  const palavrasOriginais = contarPalavras(original)
  const palavras = contarPalavras(texto)
  if (palavras < palavrasOriginais) return { ok: false, retry: true, motivo: `a resposta encolheu de ${palavrasOriginais} para ${palavras} palavras` }
  if (palavras > maximo) return { ok: false, retry: true, motivo: `a resposta passou do máximo de ${maximo} palavras (${palavras})` }
  const formais = conferirBaseFormal(texto, idioma, original, config)
  if (formais.length) return { ok: false, retry: true, motivo: `a resposta viola a base formal nas linhas que mudou:\n${listaDeOcorrencias(formais)}` }
  return { ok: true }
}

function pendenciasDe(achados: Achado[], nota: string | undefined, resolvidos: Set<string>, motivos: Map<string, string>): Pendencia[] {
  const lista: Pendencia[] = achados
    .filter((a) => !resolvidos.has(a.id))
    .map((a) => ({ id: a.id, problema: a.issue, trecho: trechoDoAchado(a), motivo: motivos.get(a.id) ?? 'sem edição aplicada' }))
  if (nota && !resolvidos.has('AUTOR')) {
    lista.push({ id: 'AUTOR', problema: nota, trecho: '', motivo: motivos.get('AUTOR') ?? 'sem edição aplicada' })
  }
  return lista
}

function resumirCheckpointParaStep(estado: PayloadCapitulo): PayloadCapitulo {
  if (!estado.carta) return estado
  const { carta } = estado
  return {
    ...estado,
    carta: {
      ...carta,
      texto: carta.arquivoTexto ? '' : carta.texto,
      auditado: carta.arquivoAuditado ? undefined : carta.auditado,
      parecer: carta.arquivoParecer ? null : carta.parecer,
      trechosAlterados: undefined,
    },
  }
}

async function hidratarCheckpoint(sessaoId: string, livro: string, resumo: PayloadCapitulo): Promise<PayloadCapitulo> {
  const carta = resumo.carta
  if (!carta) return resumo
  const precisaTexto = !carta.texto && Boolean(carta.arquivoTexto)
  const precisaAuditado = carta.auditado === undefined && Boolean(carta.arquivoAuditado)
  const precisaParecer = !carta.parecer && Boolean(carta.arquivoParecer)
  if (!precisaTexto && !precisaAuditado && !precisaParecer) {
    if (carta.texto || !carta.rodada) return resumo
    const salvo = await obterRunLocal(sessaoId)
    const cartaSalva = (salvo?.payload as Partial<PayloadCapitulo> | undefined)?.carta
    return cartaSalva ? { ...resumo, carta: cartaSalva } : resumo
  }
  const texto = precisaTexto && carta.arquivoTexto ? await lerTexto(livro, carta.arquivoTexto) : carta.texto
  const auditado =
    precisaAuditado && carta.arquivoAuditado
      ? carta.arquivoAuditado === carta.arquivoTexto
        ? texto
        : await lerTexto(livro, carta.arquivoAuditado)
      : carta.auditado
  const parecer =
    precisaParecer && carta.arquivoParecer
      ? (JSON.parse(await lerTexto(livro, carta.arquivoParecer)) as Parecer)
      : carta.parecer
  return {
    ...resumo,
    carta: {
      ...carta,
      texto,
      ...(auditado !== undefined ? { auditado } : {}),
      parecer,
    },
  }
}

function fimDoCiclo(carta: Carta, modo: ModoCapitulo): boolean {
  const required = carta.parecer?.findings.filter((a) => a.severity === 'required') ?? []
  if (carta.parecer?.verdict !== 'revise' || !required.length || carta.semEdicao === true) return true
  if (carta.noCiclo < TETO_RODADAS) return false
  if (modo === 'autonomo' && carta.noCiclo < TETO_RODADAS_CIRURGICO) {
    return !(required.length <= 2 && required.every((a) => a.basis === 'regression'))
  }
  return true
}

/** Achados `required` que o parecer final ainda carrega (só com veredito `revise`). */
function requiredQueSobram(carta: Carta): Achado[] {
  return carta.parecer?.verdict === 'revise' ? carta.parecer.findings.filter((a) => a.severity === 'required') : []
}

/**
 * Só sobra achado de voz (`V-`) no fim do ciclo. Reescrever do zero não é a resposta para voz: o ciclo já gastou o teto
 * de rodadas pontuais, e a reescrita joga fora o texto que o auditor factual aprovou. Achado sem prefixo `V-` conta como
 * factual (o caminho conservador, que continua reescrevendo).
 */
export function sobraSoAchadoDeVoz(carta: Carta): boolean {
  const required = requiredQueSobram(carta)
  return required.length > 0 && required.every((a) => a.id.startsWith('V-')) && carta.pendencias.every((p) => p.id.startsWith('V-'))
}

/** Texto para o autor: o achado de voz que o ciclo não resolveu e ficou no capítulo aceito. */
export function avisosDePendenciaDeVoz(capitulo: string, carta: Carta): string[] {
  return requiredQueSobram(carta).map((a) => {
    const trecho = trechoDoAchado(a)
    return `Capítulo ${capitulo}: pendência de voz ${a.id} sem correção depois de ${carta.noCiclo} rodada(s), aceita sem reescrita do zero${trecho ? ` (trecho: ${trecho})` : ''}: ${a.issue}`
  })
}

function montarEspera(
  capitulo: string,
  faixa: { min: number; max: number },
  avisos: string[],
  carta: Carta,
  reescritas = 0,
): EsperaDoAutor {
  const palavras = contarPalavras(carta.texto)
  return {
    capitulo,
    veredito: carta.parecer?.verdict ?? 'pass',
    rodada: carta.rodada,
    pendencias: carta.pendencias,
    palavras,
    faixa,
    dentroDaFaixa: palavras >= faixa.min && palavras <= faixa.max,
    textoAlteradoDepoisDoParecer: carta.alteradoDepoisDoParecer,
    avisosDoPlano: avisos,
    ...(reescritas > 0 ? { reescritas } : {}),
  }
}

function aprovadoParaAutopromocao(carta: Carta, faixa: { min: number; max: number }, idioma: string, config?: ConfigBaseFormal): boolean {
  const palavras = contarPalavras(carta.texto)
  return (
    carta.parecer?.verdict === 'pass' &&
    carta.pendencias.length === 0 &&
    !carta.alteradoDepoisDoParecer &&
    palavras >= minimoAceitoAutonomo(faixa.min) &&
    palavras <= maximoAceitoAutonomo(faixa.max) &&
    conferirBaseFormal(carta.texto, idioma, undefined, config).length === 0
  )
}

function avisoOpcionais(capitulo: string, opcionais: { arquivo: string; quantidade: number }): string {
  return `Capítulo ${capitulo}: ${opcionais.quantidade} achado(s) opcional(is) do auditor ficaram no texto aceito (${opcionais.arquivo}).`
}

/** Aviso de extensão abaixo do mínimo: lista as cenas do plano e nomeia o resumo. Só roda abaixo do mínimo nominal, que nunca é aceito sem expansão. */
export function avisoAbaixoDoMinimo(capitulo: string, palavras: number, faixa: { min: number; max: number }, cenas: readonly string[] = []): string {
  const resumo = cenas.length
    ? ` Cenas do plano: ${cenas.join(', ')} — alguma parte foi contada em resumo onde pedia cena.`
    : ' Alguma parte do plano foi contada em resumo onde pedia cena.'
  return `Capítulo ${capitulo}: extensão abaixo do mínimo (${palavras} palavras; faixa ${faixa.min}–${faixa.max}) depois das expansões: aprovado pelo auditor, mas o mínimo é firme e o capítulo espera o autor.${resumo}`
}


export type PastaDoEscritorAgente = {
  pasta: string
  dossiePath: string
  indicePath: string
  rascunhoPath: string
  diretorioLivro: string
  settings: string
}

export function pastaDoEscritorAgente(sessaoId: string): string {
  return join(pastaDeDados(), 'escritor-agente', sessaoId)
}

/** Caminhos da pasta de trabalho da run + cerca, sem escrever nada. */
export async function caminhosDoAgente(livro: string, capitulo: string, sessaoId: string): Promise<PastaDoEscritorAgente> {
  const pasta = pastaDoEscritorAgente(sessaoId)
  return {
    pasta,
    dossiePath: join(pasta, 'dossie.md'),
    indicePath: join(pasta, 'indice.md'),
    rascunhoPath: join(pasta, 'rascunho.md'),
    diretorioLivro: pastaDoLivro(livro),
    settings: await settingsEscritorAgente(livro, capitulo, pasta),
  }
}

/** Dossiê em duas camadas: núcleo em `dossie.md`, índice do resto do livro em `indice.md`. */
export async function prepararPastaAgente(args: { livro: string; capitulo: string; sessaoId: string; dossie: string; secao?: 'escrita' | 'intimidade' }): Promise<PastaDoEscritorAgente> {
  const caminhos = await caminhosDoAgente(args.livro, args.capitulo, args.sessaoId)
  await mkdir(caminhos.pasta, { recursive: true })
  await writeFile(caminhos.dossiePath, `${dossieParaEscritor(args.dossie)}${secaoExemplosProsa(args.dossie, args.secao ?? 'escrita')}`, 'utf-8')
  await writeFile(caminhos.indicePath, await montarIndiceAgente(args.livro, args.capitulo), 'utf-8')
  return caminhos
}

/** Fragmento `plot` das opções do escritor-agente para uma chamada. */
export function opcoesDoAgente(caminhos: PastaDoEscritorAgente): { cwd: string; agenteEscritor: { diretorioLivro: string; settings: string } } {
  return {
    cwd: caminhos.pasta,
    agenteEscritor: {
      diretorioLivro: caminhos.diretorioLivro,
      settings: caminhos.settings,
    },
  }
}

async function lerRascunhoAgente(caminhos: PastaDoEscritorAgente): Promise<string> {
  return readFile(caminhos.rascunhoPath, 'utf-8').catch(() => '')
}

/** Aprovado limpo pelo auditor e abaixo do mínimo: vai para expansão do próprio texto, não para reescrita do zero. */
function aprovadoMasCurto(carta: Carta, faixa: { min: number; max: number }): boolean {
  return (
    carta.parecer?.verdict === 'pass' &&
    carta.pendencias.length === 0 &&
    !carta.alteradoDepoisDoParecer &&
    contarPalavras(carta.texto) < minimoAceitoAutonomo(faixa.min)
  )
}

export function montarDiagnosticoReescrita(carta: Carta, faixa: { min: number; max: number }, idioma: string, cenas: readonly string[] = [], config?: ConfigBaseFormal): string {
  const palavras = contarPalavras(carta.texto)
  const limiteMinimo = minimoAceitoAutonomo(faixa.min)
  const limiteMaximo = maximoAceitoAutonomo(faixa.max)
  const abaixoDoMinimo = palavras < limiteMinimo
  const acimaDoTeto = palavras > limiteMaximo
  const foraDaFaixa = abaixoDoMinimo || acimaDoTeto
  const veredito = carta.parecer?.verdict ?? 'revise'
  const linhas: string[] = [
    veredito === 'pass' && foraDaFaixa
      ? `A tentativa anterior foi aprovada pelo auditor, mas ficou fora da faixa aceita (${palavras} palavras; faixa nominal ${faixa.min}–${faixa.max}, teto de aceite até ${limiteMaximo} (máximo +40%)).`
      : `A tentativa anterior passou por ${carta.noCiclo} rodada(s) de revisão pontual e terminou com veredito "${veredito}".`,
  ]
  if (abaixoDoMinimo) {
    linhas.push(
      '',
      '## Extensão fora da faixa',
      `- O rascunho anterior tem ${palavras} palavras, abaixo do mínimo nominal (${faixa.min} palavras; faixa ${faixa.min} a ${faixa.max}). Ajuste a extensão desenvolvendo as cenas previstas no plano sem preencher com resumo ou explicação.${cenas.length ? ` Cenas do plano: ${cenas.join(', ')} — alguma parte foi contada em resumo onde pedia cena.` : ''}`,
    )
  } else if (acimaDoTeto) {
    linhas.push(
      '',
      '## Extensão fora da faixa',
      `- O rascunho anterior tem ${palavras} palavras, acima do teto de aceite (máximo +40%: ${limiteMaximo} palavras para máximo nominal de ${faixa.max}). Ajuste a extensão enxugando redundâncias sem cortar eventos do plano.`,
    )
  }
  const required = carta.parecer?.findings.filter((a) => a.severity === 'required') ?? []
  if (required.length) {
    linhas.push('', '## Achados obrigatórios em aberto (auditor)')
    for (const a of required) {
      linhas.push(`- ${a.id}: ${a.issue} | Trecho: "${trechoDoAchado(a)}" | Instrução: ${a.instruction}`)
    }
  }
  if (carta.pendencias.length) {
    linhas.push('', '## Pendências não resolvidas na revisão')
    for (const p of carta.pendencias) {
      linhas.push(`- ${p.id}: ${p.problema}${p.trecho ? ` | Trecho: "${p.trecho}"` : ''} | Motivo: ${p.motivo}`)
    }
  }
  // A base formal trava o aceite (aprovadoParaAutopromocao): sem citá-la aqui, a reescrita não sabia o que corrigir.
  const formais = conferirBaseFormal(carta.texto, idioma, undefined, config)
  if (formais.length) {
    linhas.push('', '## Base formal violada (conferência do motor)', listaDeOcorrencias(formais))
  }
  if (carta.semEdicao) {
    linhas.push('', 'Observação: o revisor não conseguiu aplicar edições válidas ao candidato.')
  }
  return linhas.join('\n')
}

function sufixoEscrita(reescritas: number): string {
  return reescritas > 0 ? `-w${reescritas}` : ''
}

type StepTools = {
  run: <T>(id: string, fn: () => Promise<T> | T) => Promise<T>
  waitForEvent: (id: string, opts: { event: string; timeout: Date | string | number; if?: string }) => Promise<unknown>
  sendEvent: (id: string, payload: { name: string; data: Record<string, unknown> }) => Promise<unknown>
}

export function criarFuncaoCapitulo(inngest: {
  createFunction: (...args: any[]) => any
  send?: (payload: { id?: string; name: string; data: Record<string, unknown> }) => Promise<unknown>
}) {
  return inngest.createFunction(
    {
      id: 'capitulo',
      // Tentativas só para o desligamento do motor no meio de um step; todo outro erro é definitivo (inngest/repeticao.ts).
      retries: TENTATIVAS_POR_STEP,
      checkpointing: true,
      singleton: {
        key: 'has(event.data.chaveSingleton) ? event.data.chaveSingleton : event.data.livro',
        mode: 'skip',
      },
      concurrency: [
        { scope: 'fn', key: 'event.data.livro', limit: 1 },
        { scope: 'env', key: '"plot-cli-global"', limit: 1 },
      ],
      cancelOn: [
        {
          event: eventoCancelarCapitulo.name,
          if: 'async.data.sessaoId == event.data.sessaoId',
        },
      ],
      onFailure: async ({
        event,
        error,
      }: {
        event: {
          data: {
            run_id?: string
            event?: { data?: { sessaoId?: string; livro?: string; livroSessaoId?: string; invocadoPorLivro?: boolean } }
          }
        }
        error: Error
      }) => {
        const sessaoId = event.data.event?.data?.sessaoId
        if (!sessaoId) return
        if (error.name === 'ExecucaoInterrompidaError') return
        await marcarFalhou(sessaoId, error.message, event.data.run_id)
        if (event.data.event?.data?.invocadoPorLivro) return
        const livroSessaoId = event.data.event?.data?.livroSessaoId
        const livroNome = event.data.event?.data?.livro
        if (livroSessaoId && livroNome && inngest.send) {
          await inngest
            .send({
              id: `${sessaoId}:falha:${event.data.run_id ?? 'sem-run'}`,
              ...montarEventoAvancarLivro({
                livroSessaoId,
                livro: livroNome,
                origem: 'subrun-concluida',
                subrunId: sessaoId,
              }),
            })
            .catch(() => undefined)
        }
      },
      triggers: [eventoExecutarCapitulo],
    },
    async ({
      event,
      step,
      runId,
    }: {
      event: { data: z.infer<typeof eventoExecutarCapitulo.schema> }
      step: StepTools
      runId: string
    }) => {
      const { sessaoId, livro, capitulo } = event.data
      const parteAtual = event.data.parte ?? 0
      const tetoPassos = tetoDePassos(event.data.tetoPassos)
      const margemPassos = Math.min(10, Math.max(2, Math.floor(tetoPassos / 4)))
      let passos = 0
      const contarPasso = () => {
        passos++
      }
      const semOrcamento = () => passos + margemPassos >= tetoPassos
      /** `step.run` de chamada paga que atravessa a cota esgotada (429) dormindo no Inngest (inngest/espera-de-cota.ts). */
      const stepPago = <T>(id: string, fn: () => Promise<T>) => passoPago({ step, stepId: id, sessaoId, fn, contarPasso })

      const delegarContinuacao = async (estado: PayloadCapitulo, cicloAtual: number) => {
        await step.run('salvar-antes-continuacao', () =>
          salvarCheckpoint(sessaoId, estado, { ciclo: cicloAtual, inngestRunId: runId, limparInngestRunId: true }),
        )
        const proximaParte = parteAtual + 1
        if (!estado.invocadoPorLivro) {
          await step.sendEvent('continuar-em-run-nova', {
            name: eventoExecutarCapitulo.name,
            data: {
              sessaoId,
              livro,
              capitulo,
              ...(estado.modo ? { modo: estado.modo } : {}),
              ...(estado.livroSessaoId ? { livroSessaoId: estado.livroSessaoId } : {}),
              origem: 'continuacao',
              parte: proximaParte,
              chaveSingleton: `${sessaoId}:cont:${proximaParte}`,
              ...(event.data.tetoPassos !== undefined ? { tetoPassos: event.data.tetoPassos } : {}),
            },
          })
        }
        return { sessaoId, livro, capitulo, continuacao: true, parte: proximaParte }
      }

      /**
       * Pré-conferência da base formal do texto do escritor, antes da auditoria (porte de preconferirProsa do Bun):
       * o motor lista as ocorrências e o escritor corrige só essas linhas, até
       * `TENTATIVAS_BASE_FORMAL` vezes. Fica a resposta que reduz as ocorrências e preserva o resto do capítulo
       * (`conferirCorrecaoFormal`: no Bun o escritor editava o arquivo, aqui ele devolve o texto inteiro); a tentativa
       * recusada manda o motivo na seguinte. O que sobrar vai ao auditor como required.
       */
      const preconferirBaseFormal = async (
        dossie: string,
        texto: string,
        ecos: EcosDoEscritor | undefined,
        tag: string,
        sessaoBase?: string,
      ): Promise<{ texto: string; ecos: EcosDoEscritor | undefined; sessaoId?: string }> => {
        const config = configBaseFormalDoDossie(dossie)
        let atual: { texto: string; ecos: EcosDoEscritor | undefined; sessaoId?: string } = { texto, ecos, sessaoId: sessaoBase }
        let recusa: string | undefined
        const caminhosAgente = await caminhosDoAgente(livro, capitulo, sessaoId)
        const formaUnica = payload.formaEscritor === 'unica'
        const nucleoUnica = formaUnica ? `${dossieParaEscritor(dossie)}${secaoExemplosProsa(dossie, 'escrita')}` : ''
        for (let tentativa = 1; tentativa <= TENTATIVAS_BASE_FORMAL; tentativa++) {
          const ocorrencias = conferirBaseFormal(atual.texto, idiomaDoDossie(dossie), undefined, config)
          if (!ocorrencias.length) break
          if (!formaUnica) {
            await mkdir(caminhosAgente.pasta, { recursive: true })
            await writeFile(caminhosAgente.rascunhoPath, atual.texto, 'utf-8')
          }
          contarPasso()
          const bruto = await stepPago(`corrigir-formal-${tag}-t${tentativa}`, () =>
            comCancelamentoDaRun(sessaoId, livro, runId, async (abortSignal) => {
              if (atual.sessaoId) {
                const novoFork = randomUUID()
                try {
                  const res = await chamarTextoBruto(
                    loggerInngest,
                    { run: sessaoId, step: `corrigir-formal-${tag}`, efeito: `corrigir-formal:t${tentativa}`, rodada: 0, papel: 'escritor' },
                    formaUnica ? pedidoBaseFormalUnica(nucleoUnica, atual.texto, ocorrencias, recusa) : pedidoBaseFormalAgente(caminhosAgente.pasta, ocorrencias, recusa),
                    {
                      abortSignal,
                      providerOptions: {
                        plot: {
                          resumeSessionId: atual.sessaoId,
                          forkSession: true,
                          sessionId: novoFork,
                          ...(payload.esforcoEscritor ? { esforcoEscritor: payload.esforcoEscritor } : {}),
                          ...(formaUnica ? {} : opcoesDoAgente(caminhosAgente)),
                          ...(payload.formaEscritor ? { formaEscritor: payload.formaEscritor } : {}),
                        },
                      },
                    },
                  )
                  return { ...res, sessaoId: novoFork }
                } catch (erro) {
                  if (!erroDeSessaoAusente(erro)) throw erro
                }
              }
              const res = await chamarTextoBruto(
                loggerInngest,
                { run: sessaoId, step: `corrigir-formal-${tag}`, efeito: `corrigir-formal:t${tentativa}`, rodada: 0, papel: 'escritor' },
                formaUnica ? pedidoBaseFormalUnica(nucleoUnica, atual.texto, ocorrencias, recusa) : pedidoBaseFormalAgente(caminhosAgente.pasta, ocorrencias, recusa),
                {
                  abortSignal,
                  providerOptions: { plot: { ...(formaUnica ? {} : opcoesDoAgente(caminhosAgente)), ...(payload.formaEscritor ? { formaEscritor: payload.formaEscritor } : {}), ...(payload.esforcoEscritor ? { esforcoEscritor: payload.esforcoEscritor } : {}) } },
                },
              )
              return { ...res, sessaoId: undefined as string | undefined }
            }),
          )
          const separado = separarEcos(bruto.texto)
          const corrigido = separarCamadaZero(removerCercaExterna(formaUnica ? separado.prosa : await lerRascunhoAgente(caminhosAgente))).prosa
          if (tentarBloqueios(corrigido) || !corrigido.trim()) break
          const fora = conferirCorrecaoFormal(atual.texto, corrigido, ocorrencias)
          if (fora) {
            recusa = fora
            atual = { ...atual, sessaoId: bruto.sessaoId }
            continue
          }
          const restantes = conferirBaseFormal(corrigido, idiomaDoDossie(dossie), undefined, config).length
          if (restantes >= ocorrencias.length) {
            recusa = `a correção não reduziu as violações (eram ${ocorrencias.length}, ficaram ${restantes})`
            atual = { ...atual, sessaoId: bruto.sessaoId }
            continue
          }
          recusa = undefined
          atual = { texto: corrigido, ecos: separado.ecos ?? atual.ecos, sessaoId: bruto.sessaoId }
        }
        return atual
      }

      // 1. Reivindicar execução e carregar estado persistido do SQLite.
      contarPasso()
      const inicial = await step.run('iniciar-ou-retomar', () => reivindicarExecucao(sessaoId, runId))
      let cicloAtual = inicial.ciclo
      const payloadSalvo = (inicial.payload as Partial<PayloadCapitulo> | undefined) ?? {}
      const invocadoPorLivro = payloadSalvo.invocadoPorLivro ?? event.data.invocadoPorLivro
      let payload: PayloadCapitulo = {
        livro,
        capitulo,
        fase: 'inicio',
        avisos: [],
        ...payloadSalvo,
        modo: payloadSalvo.modo ?? event.data.modo ?? 'supervisionado',
        ...(payloadSalvo.soEscrita ?? event.data.soEscrita ? { soEscrita: true } : {}),
        ...(payloadSalvo.esforcoEscritor ?? event.data.esforcoEscritor
          ? { esforcoEscritor: payloadSalvo.esforcoEscritor ?? event.data.esforcoEscritor }
          : {}),
        ...(payloadSalvo.formaEscritor ?? event.data.formaEscritor
          ? { formaEscritor: payloadSalvo.formaEscritor ?? event.data.formaEscritor }
          : {}),
        ...(invocadoPorLivro ? { invocadoPorLivro: true } : {}),
        ...(payloadSalvo.livroSessaoId ?? event.data.livroSessaoId
          ? { livroSessaoId: payloadSalvo.livroSessaoId ?? event.data.livroSessaoId }
          : {}),
        reescritas: payloadSalvo.reescritas ?? 0,
      }
      const notificarSeNecessario = async () => {
        if (!payload.invocadoPorLivro) {
          await notificarEsteiraLivroSePertence(step, payload.livroSessaoId, livro, sessaoId)
        }
      }

      // O dossiê sai de `plot_dossies`, fora de step: a leitura é a mesma em toda repetição da função, porque o step
      // 'montar-dossie' o grava uma vez. Run antiga, com o dossiê no payload, continua lendo dele.
      let dossieDaRun: DossieDaRun | undefined
      const exigirDossie = async () => {
        if (!dossieDaRun) {
          dossieDaRun =
            payload.dossie && payload.aceitos
              ? { dossie: payload.dossie, aceitos: payload.aceitos }
              : payload.dossieGravado
                ? await lerDossieDaRun(sessaoId)
                : undefined
        }
        if (!dossieDaRun || !payload.faixa || payload.ordem === undefined) {
          throw new Error('Estado do capítulo incompleto: dossiê não foi montado')
        }
        return {
          dossie: dossieDaRun.dossie,
          faixa: payload.faixa,
          aceitos: dossieDaRun.aceitos,
          ordem: payload.ordem,
          cenas: payload.cenas ?? [],
          intimate: payload.intimate ?? false,
          avisos: payload.avisos ?? [],
        }
      }

      /**
       * Registrador da memória no aceite (tarefa de 07/12/2026): o delta de continuidade do texto aceito, com os fatos fora
       * do CANON marcados. Falhou ou foi recusado duas vezes: fica a continuidade do último parecer do auditor, com aviso.
       * Sem dossiê (run antiga) não há CANON para o pedido, e vale o mesmo recuo.
       */
      const registrarNoAceite = async (carta: Carta, sufixo: string): Promise<RegistroDeContinuidade> => {
        const doAuditor = carta.parecer?.continuity ?? { summary: 'Edição autoral', facts: [], openThreads: [] }
        let base: Awaited<ReturnType<typeof exigirDossie>>
        try {
          base = await exigirDossie()
        } catch (erro) {
          const motivo = erro instanceof Error ? erro.message : String(erro)
          return { continuidade: doAuditor, origem: 'auditor', aviso: `Capítulo ${capitulo}: o registrador da memória não rodou, e a continuidade gravada é a do último parecer do auditor. Motivo: ${motivo}` }
        }
        return registrarContinuidade({
          step,
          contarPasso,
          sessaoId,
          inngestRunId: runId,
          livro,
          tipo: 'capitulo',
          capitulo,
          sufixo,
          rodada: carta.rodada,
          dossie: base.dossie,
          texto: carta.texto,
          aceitos: base.aceitos,
          ordem: base.ordem,
          doAuditor,
        })
      }

      // 2. Se chegou decisão do autor (`POST /plot/decidir`), lê `plot_decisoes` e aplica antes de seguir.
      if (payload.fase === 'decisao') {
        contarPasso()
        const aplicada = await step.run('aplicar-decisao', async () => {
          const decisao = await lerDecisao(sessaoId, cicloAtual)
          if (!decisao) throw new Error(`Decisão ausente para sessão ${sessaoId} ciclo ${cicloAtual}`)
          const carta = payload.carta
          if (!carta) throw new Error(`Carta ausente para aplicar decisão da sessão ${sessaoId}`)
          if (decisao.decisao === 'nova-rodada') {
            const proximaCarta: Carta = {
              ...carta,
              decisao: 'nova-rodada',
              nota: decisao.nota,
              noCiclo: 0,
            }
            const proximoEstado: PayloadCapitulo = {
              ...payload,
              fase: 'ciclo',
              faseCiclo: 'auditar_inicial',
              carta: proximaCarta,
              espera: undefined,
            }
            const proximoCiclo = cicloAtual + 1
            await salvarCheckpoint(sessaoId, proximoEstado, { ciclo: proximoCiclo, inngestRunId: runId })
            return { tipo: 'nova-rodada' as const, estado: proximoEstado, ciclo: proximoCiclo }
          }
          if (decisao.decisao === 'editar') {
            return { tipo: 'editar' as const, estado: payload, ciclo: cicloAtual, arquivo: decisao.arquivo }
          }
          return { tipo: decisao.decisao, estado: payload, ciclo: cicloAtual }
        })

        if (aplicada.tipo === 'descartar') {
          const carta = payload.carta!
          const resultado: ResultadoDoCapitulo = {
            decisao: 'descartar',
            palavras: contarPalavras(carta.texto),
            avisos: payload.avisos,
          }
          const finalPayload: PayloadCapitulo = { ...payload, fase: 'concluido', espera: undefined, resultado }
          contarPasso()
          await step.run('marcar-descartado', () => marcarConcluido(sessaoId, 'descartado', finalPayload, runId))
          await notificarSeNecessario()
          return resultado
        }

        if (aplicada.tipo === 'aceitar' || aplicada.tipo === 'editar') {
          const carta = payload.carta!
          if (aplicada.tipo === 'aceitar' && !carta.parecer) {
            throw new Error('Não há parecer do auditor para promover a continuidade')
          }
          let textoFinal = carta.texto
          let cartaParaRegistro = carta
          let sufixoRegistro = ''
          if (aplicada.tipo === 'editar') {
            contarPasso()
            const copia = await step.run('ler-copia-autoral', () => lerCopiaAutoral(livro, aplicada.arquivo!, carta.texto))
            textoFinal = copia.texto
            cartaParaRegistro = { ...carta, texto: textoFinal }
            sufixoRegistro = ':autoral'
          }
          const registro = await registrarNoAceite(cartaParaRegistro, sufixoRegistro)
          contarPasso()
          const resultado = await step.run('promover', async () => {
            await exigirDonaAtiva(sessaoId, livro, 'capitulo', runId)
            const opcionais = await gravarOpcionaisEmAberto(livro, capitulo, textoFinal, carta.arquivos ?? [])
            const fatosNovos = await gravarFatosNovos(livro, capitulo, registro.continuidade)
            const arquivosDaRun = unir(unir(carta.arquivos, opcionais?.arquivo), fatosNovos)
            const { commit, arquivo } = await promoverNoLivro(livro, capitulo, textoFinal, registro.continuidade, arquivosDaRun, registro.origem)
            const pendentes = await revisoesPendentes(livro, capitulo)
            const res: ResultadoDoCapitulo = {
              decisao: aplicada.tipo,
              palavras: contarPalavras(textoFinal),
              commit,
              arquivo,
              avisos: [...payload.avisos, ...(opcionais ? [avisoOpcionais(capitulo, opcionais)] : []), ...(registro.aviso ? [registro.aviso] : [])],
              ...(opcionais ? { opcionaisEmAberto: opcionais.quantidade } : {}),
              ...(pendentes.length ? { revisaoPendente: pendentes } : {}),
            }
            const finalPayload: PayloadCapitulo = { ...payload, fase: 'concluido', carta: cartaParaRegistro, espera: undefined, resultado: res }
            await marcarConcluido(sessaoId, 'concluido', finalPayload, runId)
            return res
          })
          await notificarSeNecessario()
          return resultado
        }

        payload = aplicada.estado
        cicloAtual = aplicada.ciclo
      }

      // 3. Conferir plano + montar dossiê
      if (payload.fase === 'inicio') {
        contarPasso()
        const conferencia = await step.run('conferir-plano', () => conferirPlano(livro, capitulo))
        if (conferencia.bloqueios.length) {
          const resultado: ResultadoDoCapitulo = {
            decisao: 'bloqueado',
            palavras: 0,
            bloqueios: conferencia.bloqueios,
            avisos: conferencia.avisos,
          }
          const finalPayload: PayloadCapitulo = { ...payload, fase: 'concluido', avisos: conferencia.avisos, resultado }
          contarPasso()
          await step.run('marcar-bloqueado', () => marcarConcluido(sessaoId, 'concluido', finalPayload, runId))
          await notificarSeNecessario()
          return resultado
        }

        contarPasso()
        payload = await step.run('montar-dossie', async () => {
          // Os artefatos soltos de outra run do capítulo saem do caminho antes desta gravar rodada-00 (achado 8).
          await arquivarArtefatosSoltos(livro, capitulo, sessaoId)
          const dossie = await montarDossie(livro, capitulo)
          await gravarDossieDaRun(sessaoId, { dossie: dossie.texto, aceitos: dossie.aceitos })
          const proximo: PayloadCapitulo = {
            ...payload,
            fase: 'escrita',
            avisos: conferencia.avisos,
            dossieGravado: true,
            faixa: dossie.faixa,
            ordem: dossie.ordem,
            cenas: dossie.sceneIds,
            intimate: dossie.intimate,
          }
          await salvarCheckpoint(sessaoId, proximo, { inngestRunId: runId })
          return proximo
        })
      }

      // 4 a 6. Loop de fases produtivas: escrita / reescrita -> intimidade -> ciclo (auditar/revisar/reauditar)
      while (
        payload.fase === 'escrita' ||
        payload.fase === 'reescrita' ||
        payload.fase === 'intimidade' ||
        payload.fase === 'ciclo'
      ) {
        const reescritasAtuais = payload.reescritas ?? 0
        const w = sufixoEscrita(reescritasAtuais)

        // 4a. Escrever o capítulo completo numa única chamada com --session-id novo por tentativa
        if (payload.fase === 'escrita') {
          if (semOrcamento()) return delegarContinuacao(payload, cicloAtual)
          const { dossie, faixa } = await exigirDossie()
          const preparoAgente = await step.run(`preparar-pasta-agente${w}`, () =>
            prepararPastaAgente({ livro, capitulo, sessaoId, dossie }),
          )
          const formaUnica = payload.formaEscritor === 'unica'
          const nucleoUnica = formaUnica ? await readFile(preparoAgente.dossiePath, 'utf-8') : ''
          const indiceUnica = formaUnica ? await readFile(preparoAgente.indicePath, 'utf-8') : ''

          contarPasso()
          const bruto = await stepPago('escrever', () =>
            comCancelamentoDaRun(sessaoId, livro, runId, async (abortSignal) => {
              const novaSessao = randomUUID()
              const res = await chamarTextoBruto(
                loggerInngest,
                { run: sessaoId, step: 'escrever', efeito: 'escrever', rodada: 0, papel: 'escritor' },
                formaUnica ? pedidoEscritorUnica(nucleoUnica, indiceUnica, tamanhoPedidoAoEscritor(faixa)) : pedidoEscritorAgente(preparoAgente.pasta, tamanhoPedidoAoEscritor(faixa)),
                {
                  abortSignal,
                  providerOptions: {
                    plot: {
                      sessionId: novaSessao,
                      ...(payload.esforcoEscritor ? { esforcoEscritor: payload.esforcoEscritor } : {}),
                      ...(formaUnica ? { formaEscritor: 'unica' as const } : opcoesDoAgente(preparoAgente)),
                    },
                  },
                },
              )
              return { ...res, sessaoId: novaSessao }
            }),
          )
          const separado = separarEcos(bruto.texto)
          const conteudoAgente = formaUnica ? separado.prosa : await lerRascunhoAgente(preparoAgente)
          const { prosa: prosaInicial } = separarCamadaZero(removerCercaExterna(conteudoAgente))
          const bloqueio = tentarBloqueios(bruto.texto)
          if (bloqueio) throw new Error(`O escritor bloqueou o capítulo: ${bloqueio.join('; ')}`)
          if (!prosaInicial.trim()) throw new Error(formaUnica ? 'O escritor terminou sem entregar o capítulo na resposta.' : 'O escritor-agente terminou sem escrever rascunho.md na pasta de trabalho.')
          const { texto, ecos: ecosDeclarados, sessaoId: sessaoAposFormal } = await preconferirBaseFormal(
            dossie,
            prosaInicial,
            separado.ecos,
            `escrita${w}`,
            bruto.sessaoId,
          )
          const sessaoEscritorAtual = sessaoAposFormal ?? bruto.sessaoId

          if (payload.soEscrita) {
            contarPasso()
            const resultado = await step.run('gravar-so-escrita', async () => {
              await exigirDonaAtiva(sessaoId, livro, 'capitulo', runId)
              const rascunho = await gravarRascunho(livro, capitulo, 0, texto)
              await ecosConferidos(livro, capitulo, ecosDeclarados)
              const res: ResultadoDoCapitulo = {
                decisao: 'so_escrita',
                palavras: contarPalavras(texto),
                arquivo: rascunho,
                ...(payload.avisos.length ? { avisos: payload.avisos } : {}),
              }
              const finalPayload: PayloadCapitulo = {
                ...payload,
                fase: 'concluido',
                sessaoEscritor: sessaoEscritorAtual,
                resultado: res,
              }
              await marcarConcluido(sessaoId, 'concluido', finalPayload, runId)
              return res
            })
            await notificarSeNecessario()
            return resultado
          }

          contarPasso()
          const resumoEscrita = await step.run('gravar-rascunho-0', async () => {
            await exigirDonaAtiva(sessaoId, livro, 'capitulo', runId)
            const rascunho = await gravarRascunho(livro, capitulo, 0, texto)
            const ecos = await ecosConferidos(livro, capitulo, ecosDeclarados)
            const carta: Carta = {
              texto,
              rodada: 0,
              noCiclo: 0,
              parecer: null,
              pendencias: [],
              alteradoDepoisDoParecer: false,
              arquivos: [rascunho],
              arquivoTexto: rascunho,
              ...(ecos ? { ecos } : {}),
            }
            const proximo: PayloadCapitulo = {
              ...payload,
              fase: 'intimidade',
              sessaoEscritor: sessaoEscritorAtual,
              carta,
            }
            await salvarCheckpoint(sessaoId, proximo, { inngestRunId: runId })
            return resumirCheckpointParaStep(proximo)
          })
          payload = await hidratarCheckpoint(sessaoId, livro, resumoEscrita)
          continue
        }

        // 4b. Reescrita limpa ou expansão (reaproveita a sessão com --resume --fork-session quando disponível)
        if (payload.fase === 'reescrita') {
          if (semOrcamento()) return delegarContinuacao(payload, cicloAtual)
          const { dossie, faixa, cenas } = await exigirDossie()
          const cartaAnterior = payload.carta!
          const tag = `w${reescritasAtuais}`
          const preparoAgente = await step.run(`preparar-pasta-agente-${tag}`, () =>
            prepararPastaAgente({ livro, capitulo, sessaoId, dossie }),
          )
          await step.run(`preparar-rascunho-${tag}`, async () => {
            if (payload.modoReescrita === 'expansao') await writeFile(preparoAgente.rascunhoPath, cartaAnterior.texto, 'utf-8')
            else await rm(preparoAgente.rascunhoPath, { force: true })
          })
          const formaUnica = payload.formaEscritor === 'unica'
          const nucleoUnica = formaUnica ? await readFile(preparoAgente.dossiePath, 'utf-8') : ''
          const indiceUnica = formaUnica ? await readFile(preparoAgente.indicePath, 'utf-8') : ''
          contarPasso()
          const bruto = await stepPago(`reescrever-${tag}`, () =>
            comCancelamentoDaRun(sessaoId, livro, runId, async (abortSignal) => {
              if (payload.sessaoEscritor) {
                const novoFork = randomUUID()
                try {
                  const res = await chamarTextoBruto(
                    loggerInngest,
                    { run: sessaoId, step: `reescrever-${tag}`, efeito: `reescrever-${tag}`, rodada: 0, papel: 'escritor' },
                    payload.modoReescrita === 'expansao'
                      ? formaUnica
                        ? pedidoExpansaoUnica(nucleoUnica, indiceUnica, faixa, cartaAnterior.texto, cenas)
                        : pedidoExpansaoAgente(preparoAgente.pasta, faixa, cartaAnterior.texto, cenas)
                      : formaUnica
                        ? pedidoReescritaUnica(nucleoUnica, indiceUnica, payload.diagnosticoReescrita ?? '', tamanhoPedidoAoEscritor(faixa))
                        : pedidoReescritaAgente(preparoAgente.pasta, payload.diagnosticoReescrita ?? '', tamanhoPedidoAoEscritor(faixa)),
                    { abortSignal, providerOptions: { plot: { resumeSessionId: payload.sessaoEscritor, forkSession: true, sessionId: novoFork, ...(payload.formaEscritor ? { formaEscritor: payload.formaEscritor } : {}), ...(formaUnica ? {} : opcoesDoAgente(preparoAgente)) } } },
                  )
                  return { ...res, sessaoId: novoFork }
                } catch (erro) {
                  if (!erroDeSessaoAusente(erro)) throw erro
                }
              }
              const novaSessao = randomUUID()
              const res = await chamarTextoBruto(
                loggerInngest,
                { run: sessaoId, step: `reescrever-${tag}`, efeito: `reescrever-${tag}`, rodada: 0, papel: 'escritor' },
                payload.modoReescrita === 'expansao'
                  ? formaUnica
                    ? pedidoExpansaoUnica(nucleoUnica, indiceUnica, faixa, cartaAnterior.texto, cenas)
                    : pedidoExpansaoAgente(preparoAgente.pasta, faixa, cartaAnterior.texto, cenas)
                  : formaUnica
                    ? pedidoReescritaUnica(nucleoUnica, indiceUnica, payload.diagnosticoReescrita ?? '', tamanhoPedidoAoEscritor(faixa))
                    : pedidoReescritaAgente(preparoAgente.pasta, payload.diagnosticoReescrita ?? '', tamanhoPedidoAoEscritor(faixa)),
                {
                  abortSignal,
                  providerOptions: {
                    plot: {
                      sessionId: novaSessao,
                      ...(payload.esforcoEscritor ? { esforcoEscritor: payload.esforcoEscritor } : {}),
                      ...(formaUnica ? { formaEscritor: 'unica' as const } : opcoesDoAgente(preparoAgente)),
                    },
                  },
                },
              )
              return { ...res, sessaoId: novaSessao }
            }),
          )
          const separado = separarEcos(bruto.texto)
          const conteudoAgente = formaUnica ? separado.prosa : await lerRascunhoAgente(preparoAgente)
          const { prosa: prosaReescrita } = separarCamadaZero(removerCercaExterna(conteudoAgente))
          const bloqueio = tentarBloqueios(bruto.texto)
          if (bloqueio) {
            if (payload.modo === 'autonomo') {
              throw new Error(
                `Capítulo ${capitulo} reprovado no modo autônomo: escritor bloqueou a reescrita ${tag} (${bloqueio.join('; ') || 'sem motivo'}).`,
              )
            }
            const pendenciasBloqueio: Pendencia[] = bloqueio.map((motivo, idx) => ({
              id: `ESCRITOR-${idx + 1}`,
              problema: motivo,
              trecho: '',
              motivo: 'o escritor bloqueou a reescrita limpa',
            }))
            const cartaBloqueada: Carta = {
              ...cartaAnterior,
              pendencias: [...cartaAnterior.pendencias, ...pendenciasBloqueio],
            }
            const espera: EsperaDoAutor = {
              ...montarEspera(capitulo, faixa, payload.avisos, cartaBloqueada, reescritasAtuais),
              veredito: 'blocked',
            }
            const estadoEspera: PayloadCapitulo = {
              ...payload,
              fase: 'esperando_autor',
              faseCiclo: undefined,
              carta: cartaBloqueada,
              espera,
            }
            contarPasso()
            await step.run(`marcar-esperando-autor-${tag}`, () => marcarEsperandoAutor(sessaoId, estadoEspera, cicloAtual, runId))
            await notificarSeNecessario()
            return { sessaoId, livro, capitulo, estado: 'esperando_autor', ciclo: cicloAtual, espera }
          }
          if (!prosaReescrita.trim()) throw new Error('O escritor-agente terminou sem escrever rascunho.md na pasta de trabalho.')

          const { texto, ecos: ecosDeclarados, sessaoId: sessaoAposFormal } = await preconferirBaseFormal(
            dossie,
            prosaReescrita,
            separado.ecos,
            `reescrita-${tag}`,
            bruto.sessaoId,
          )
          contarPasso()
          const resumoReescrita = await step.run(`gravar-reescrita-${tag}`, async () => {
            await exigirDonaAtiva(sessaoId, livro, 'capitulo', runId)
            const rascunho = await gravarRascunhoReescrita(livro, capitulo, reescritasAtuais, texto)
            const ecos = await ecosConferidos(livro, capitulo, ecosDeclarados)
            const novaCarta: Carta = {
              texto,
              rodada: cartaAnterior.rodada + 1,
              noCiclo: 0,
              parecer: null,
              pendencias: [],
              alteradoDepoisDoParecer: false,
              arquivos: unir(cartaAnterior.arquivos, rascunho),
              arquivoTexto: rascunho,
              ...(ecos ? { ecos } : {}),
            }
            const proximo: PayloadCapitulo = {
              ...payload,
              fase: 'intimidade',
              faseCiclo: undefined,
              sessaoEscritor: sessaoAposFormal ?? bruto.sessaoId,
              carta: novaCarta,
            }
            await salvarCheckpoint(sessaoId, proximo, { ciclo: cicloAtual, inngestRunId: runId })
            return resumirCheckpointParaStep(proximo)
          })
          payload = await hidratarCheckpoint(sessaoId, livro, resumoReescrita)
          continue
        }

        // 5. Intimidade (quando `intimate: true`)
        if (payload.fase === 'intimidade') {
          const { dossie, faixa, intimate } = await exigirDossie()
          const carta = payload.carta!
          if (!intimate) {
            payload = { ...payload, fase: 'ciclo', faseCiclo: 'auditar_inicial' }
          } else {
            if (semOrcamento()) return delegarContinuacao(payload, cicloAtual)
            const maximoIntimidade = maximoAceitoAutonomo(faixa.max)
            const idioma = idiomaDoDossie(dossie)
            const configBaseFormal = configBaseFormalDoDossie(dossie)
            // Modo agente (padrão): a intimidade edita só as cenas íntimas em `rascunho.md` da pasta da run; o motor lê o arquivo depois.
            // No modo 'unica' fica a chamada sem ferramentas que devolve o capítulo inteiro.
            const intimidadeAgente = payload.formaEscritor !== 'unica'
            const preparoIntimidade = intimidadeAgente
              ? await step.run(`preparar-pasta-intimidade${w}`, () => prepararPastaAgente({ livro, capitulo, sessaoId, dossie, secao: 'intimidade' }))
              : undefined
            const pedido = preparoIntimidade ? pedidoIntimidadeAgente(preparoIntimidade.pasta, maximoIntimidade) : pedidoIntimidade(dossie, carta.texto, maximoIntimidade)
            const pedidoComErro = (motivo: string) => (preparoIntimidade ? pedidoIntimidadeAgenteComErro(pedido, motivo) : pedidoIntimidadeComErro(pedido, motivo))
            const identidade = { run: sessaoId, step: `intimidade${w}`, efeito: 'intimidade', rodada: carta.rodada, papel: 'intimidade' as const }

            // Uma chamada da intimidade. No agente, o rascunho volta ao texto do escritor antes de cada chamada (a tentativa recusada
            // não contamina o reenvio) e o arquivo editado é lido dentro do step, para o resultado ficar memorizado com ele.
            const chamarIntimidade = async (pedidoUsado: string, idUsada: typeof identidade) => {
              try {
                const res = await comCancelamentoDaRun(sessaoId, livro, runId, async (abortSignal) => {
                  if (!preparoIntimidade) return chamarTextoBruto(loggerInngest, idUsada, pedidoUsado, { abortSignal })
                  await writeFile(preparoIntimidade.rascunhoPath, carta.texto, 'utf-8')
                  const opcoes = { abortSignal, providerOptions: { plot: opcoesDoAgente(preparoIntimidade) } }
                  let r = await chamarTextoBruto(loggerInngest, idUsada, pedidoUsado, opcoes)
                  if (r.doRecibo) {
                    // Recibo pago antes de a run cair: o arquivo editado se perdeu com o rascunho reposto acima. Paga de novo.
                    await invalidarRecibo(r.chave)
                    r = await chamarTextoBruto(loggerInngest, idUsada, pedidoUsado, opcoes)
                  }
                  return { ...r, texto: tentarBloqueios(r.texto) ? r.texto : await lerRascunhoAgente(preparoIntimidade) }
                })
                return { recusado: false as const, texto: res.texto, chave: res.chave }
              } catch (erro) {
                if (erro instanceof ProviderRefusalError) return { recusado: true as const }
                throw erro
              }
            }

            const aplicarAvisoIntimidade = async (motivo: string) => {
              const proximo: PayloadCapitulo = {
                ...payload,
                fase: 'ciclo',
                faseCiclo: 'auditar_inicial',
                avisos: [...payload.avisos, `Intimidade não aplicada: ${motivo}. O rascunho do escritor foi mantido.`],
              }
              contarPasso()
              await step.run(`intimidade${w}-aviso`, () => salvarCheckpoint(sessaoId, proximo, { ciclo: cicloAtual, inngestRunId: runId }))
              return proximo
            }

            const concluirIntimidade = async (textoDesenvolvido: string) => {
              contarPasso()
              const resumoIntimidade = await step.run(`gravar-intimidade${w}`, async () => {
                await exigirDonaAtiva(sessaoId, livro, 'capitulo', runId)
                const trechosAlterados = buildChangedSpans(carta.texto, textoDesenvolvido).map(({ spanId, before, after }) => ({
                  spanId,
                  before,
                  after,
                }))
                const arquivo = await gravarRascunhoIntimidade(livro, capitulo, textoDesenvolvido, reescritasAtuais)
                const proximo: PayloadCapitulo = {
                  ...payload,
                  fase: 'ciclo',
                  faseCiclo: 'auditar_inicial',
                  carta: {
                    ...carta,
                    texto: textoDesenvolvido,
                    trechosAlterados,
                    arquivoTexto: arquivo,
                    arquivos: unir(carta.arquivos, arquivo),
                  },
                }
                await salvarCheckpoint(sessaoId, proximo, { ciclo: cicloAtual, inngestRunId: runId })
                return resumirCheckpointParaStep(proximo)
              })
              return hidratarCheckpoint(sessaoId, livro, resumoIntimidade)
            }

            contarPasso()
            const previaIntimidade = preparoIntimidade ? null : await step.run(`intimidade${w}:previo`, async () => {
              const guardada = await procurarRecibo({ ...identidade, prompt: pedido })
              if (!guardada || guardada.valido) return null
              const textoGuardado = removerCercaExterna(guardada.texto)
              const v = validarIntimidade(textoGuardado, carta.texto, maximoIntimidade, idioma, configBaseFormal)
              if (v.ok || !v.retry) return null
              const reenvio = await procurarRecibo({
                ...identidade,
                efeito: 'intimidade:reenvio',
                prompt: pedidoComErro(v.motivo),
              })
              if (!reenvio?.valido) return null
              const textoReenvio = removerCercaExterna(reenvio.texto)
              return validarIntimidade(textoReenvio, carta.texto, maximoIntimidade, idioma, configBaseFormal).ok ? textoReenvio : null
            })

            if (previaIntimidade) {
              payload = await concluirIntimidade(previaIntimidade)
            } else {
              contarPasso()
              const primeira = await stepPago(`intimidade${w}`, () => chamarIntimidade(pedido, identidade))

              if (primeira.recusado) {
                payload = await aplicarAvisoIntimidade('o modelo recusou a resposta')
              } else {
                const textoPrimeira = removerCercaExterna(primeira.texto)
                const validacao = validarIntimidade(textoPrimeira, carta.texto, maximoIntimidade, idioma, configBaseFormal)
                if (validacao.ok) {
                  payload = await concluirIntimidade(textoPrimeira)
                } else {
                  contarPasso()
                  await step.run(`intimidade${w}:invalidar-1`, () => invalidarRecibo(primeira.chave))
                  if (!validacao.retry) {
                    payload = await aplicarAvisoIntimidade(validacao.motivo)
                  } else {
                    const pedidoReenviado = pedidoComErro(validacao.motivo)
                    const identidadeReenvio = { ...identidade, efeito: 'intimidade:reenvio' }
                    contarPasso()
                    const segunda = await stepPago(`intimidade${w}:reenvio`, () => chamarIntimidade(pedidoReenviado, identidadeReenvio))
                    if (segunda.recusado) {
                      payload = await aplicarAvisoIntimidade('o modelo recusou a resposta reenviada')
                    } else {
                      const textoSegunda = removerCercaExterna(segunda.texto)
                      const segundaValidacao = validarIntimidade(textoSegunda, carta.texto, maximoIntimidade, idioma, configBaseFormal)
                      if (!segundaValidacao.ok) {
                        contarPasso()
                        await step.run(`intimidade${w}:invalidar-2`, () => invalidarRecibo(segunda.chave))
                        payload = await aplicarAvisoIntimidade(`a resposta reenviada não passou na trava: ${segundaValidacao.motivo}`)
                      } else {
                        payload = await concluirIntimidade(textoSegunda)
                      }
                    }
                  }
                }
              }
            }
          }
          continue
        }

        // 6. Ciclo: auditar -> (revisar -> reauditar)* até o teto ou pass/blocked/semEdicao
        if (payload.fase === 'ciclo') {
          const { dossie, faixa, aceitos, ordem, cenas } = await exigirDossie()
          let carta = payload.carta!
          let faseCiclo: FaseCiclo = payload.faseCiclo ?? 'auditar_inicial'

          const executarAuditoria = async (id: 'auditar' | 'reauditar') => {
            const pularPorTeto = payload.modo !== 'autonomo' && carta.noCiclo >= TETO_RODADAS
            if (carta.parecer && (carta.auditado === carta.texto || pularPorTeto || carta.nota)) return false
            const anterior = carta.parecer?.findings.filter((a) => a.severity === 'required')
            const reauditoria = anterior !== undefined
            const anteriorFactual = anterior?.filter((a) => !a.id.startsWith('V-'))
            const anteriorVoz = anterior?.filter((a) => a.id.startsWith('V-'))
            const base = carta.parecer ? carta.auditado : undefined
            const trechos =
              base !== undefined && carta.parecer
                ? vincularFindingsAosTrechos(buildChangedSpans(base, carta.texto), carta.parecer.findings, base, carta.texto)
                : []
            const trechosFactual = trechos.map((t) => ({ ...t, findings: (t.findings ?? []).filter((fid) => !fid.startsWith('V-')) }))
            const trechosVoz = trechos.map((t) => ({ ...t, findings: (t.findings ?? []).filter((fid) => fid.startsWith('V-')) }))
            const acumulada = acumularContinuidade(aceitos, { antesDaOrdem: ordem })

            // 1. Especialista A (Auditor Factual): `claude/sonnet-medium` (zero agy em capítulo).
            // Na reauditoria, roda apenas se havia required factual anterior.
            let parecerFactual: ParecerFactual
            const avisosNovos: string[] = []
            if (!reauditoria || (anteriorFactual && anteriorFactual.length > 0)) {
              const promptFactual = pedidoAuditorFactual(dossie, carta.texto, anteriorFactual, trechosFactual)
              const conferirFactual = (valor: ParecerFactual) =>
                validarParecerFactual({
                  parecer: normalizarPrefixoAchados(valor, 'F-'),
                  capitulo,
                  candidato: carta.texto,
                  dossie,
                  acumulada,
                  base,
                  trechos: trechosFactual,
                  cenas,
                  requiredAnteriores: anteriorFactual?.map((a) => a.id),
                  continuidadeAnterior: carta.parecer?.continuity,
                })

              const res = await chamarEstruturadoInngest({
                step,
                contarPasso,
                sessaoId,
                inngestRunId: runId,
                livro,
                tipo: 'capitulo',
                identidade: { run: sessaoId, step: `${id}-factual${w}`, efeito: 'auditar-factual', rodada: carta.rodada, papel: 'auditor-factual' },
                stepId: `${id}-factual${w}-r${carta.rodada}`,
                prompt: promptFactual,
                schema: parecerFactualSchema,
                conferir: conferirFactual,
              })
              parecerFactual = res.valor
            } else {
              parecerFactual = {
                chapterId: capitulo,
                verdict: 'pass',
                findings: [],
                resolutions: [],
                ...(carta.parecer?.sceneCoverage ? { sceneCoverage: carta.parecer.sceneCoverage } : {}),
                continuity: carta.parecer?.continuity ?? { summary: '', facts: [], openThreads: [] },
              }
            }

            // 2. Especialista B (Afinador de Voz & Anti-IA): `claude/opus-medium` em dossiê minúsculo e estável.
            // Na reauditoria, roda se havia required de voz ou se houve trechos alterados (para conferir regressão).
            let parecerVoz: ParecerVoz
            if (!reauditoria || (anteriorVoz && anteriorVoz.length > 0) || trechosVoz.length > 0) {
              const apenasRegressao = reauditoria && (!anteriorVoz || anteriorVoz.length === 0)
              const promptVoz = pedidoAuditorVoz(dossie, carta.texto, anteriorVoz, trechosVoz, {
                base,
                ecos: carta.ecos,
                apenasRegressao,
              })
              const resVoz = await chamarEstruturadoInngest({
                step,
                contarPasso,
                sessaoId,
                inngestRunId: runId,
                livro,
                tipo: 'capitulo',
                identidade: { run: sessaoId, step: `${id}-voz${w}`, efeito: 'auditar-voz', rodada: carta.rodada, papel: 'auditor-voz' },
                stepId: `${id}-voz${w}-r${carta.rodada}`,
                prompt: promptVoz,
                schema: parecerVozSchema,
                conferir: (valor) =>
                  validarParecerVoz({
                    parecer: normalizarPrefixoAchados(valor, 'V-'),
                    capitulo,
                    candidato: carta.texto,
                    dossie,
                    acumulada,
                    base,
                    trechos: trechosVoz,
                    requiredAnteriores: anteriorVoz?.map((a) => a.id),
                  }),
              })
              parecerVoz = resVoz.valor
            } else {
              parecerVoz = {
                chapterId: capitulo,
                verdict: 'pass',
                findings: [],
                resolutions: [],
              }
            }

            // Funde F-* e V-* e rebaixa novos fora dos trechos alterados na reauditoria.
            const parecerFundido = fundirPareceres(parecerFactual, parecerVoz)
            const { parecer } = rebaixarNovosForaDosTrechos(parecerFundido, reauditoria, carta.noCiclo < TETO_RODADAS)

            contarPasso()
            const proximoPasso = 'revisar' as const
            const resumoParecer = await step.run(`gravar-parecer-${id}${w}-r${carta.rodada + 1}`, async () => {
              await exigirDonaAtiva(sessaoId, livro, 'capitulo', runId)
              const arquivoDoParecer = await gravarParecer(livro, capitulo, carta.rodada + 1, parecer)
              const doAutor = carta.pendencias.filter((p) => p.id === 'AUTOR')
              const bloqueadas = parecer.verdict === 'blocked' ? parecer.findings.filter((a) => a.severity === 'required') : []
              const pendencias: Pendencia[] = [
                ...bloqueadas.map((a) => ({
                  id: a.id,
                  problema: a.issue,
                  trecho: trechoDoAchado(a),
                  motivo: 'o auditor bloqueou o capítulo (impasse estrutural)',
                })),
                ...doAutor,
              ]
              const novaCarta: Carta = {
                ...carta,
                parecer,
                auditado: carta.texto,
                pendencias,
                alteradoDepoisDoParecer: false,
                ...(carta.arquivoTexto ? { arquivoAuditado: carta.arquivoTexto } : {}),
                arquivoParecer: arquivoDoParecer,
                arquivos: unir(carta.arquivos, arquivoDoParecer),
              }
              const estadoAtualizado: PayloadCapitulo = {
                ...payload,
                ...(avisosNovos.length ? { avisos: [...new Set([...(payload.avisos ?? []), ...avisosNovos])] } : {}),
                fase: 'ciclo',
                faseCiclo: proximoPasso,
                carta: novaCarta,
              }
              await salvarCheckpoint(sessaoId, estadoAtualizado, { ciclo: cicloAtual, inngestRunId: runId })
              return resumirCheckpointParaStep(estadoAtualizado)
            })
            payload = await hidratarCheckpoint(sessaoId, livro, resumoParecer)
            carta = payload.carta!
            return true
          }

          if (faseCiclo === 'auditar_inicial') {
            if (semOrcamento()) return delegarContinuacao({ ...payload, faseCiclo }, cicloAtual)
            await executarAuditoria('auditar')
            faseCiclo = 'revisar'
          }

          for (;;) {
            if (faseCiclo === 'revisar') {
              const parecer = carta.parecer as Parecer
              const dePe = new Set(carta.pendencias.map((p) => p.id))
              const required =
                parecer.verdict === 'revise'
                  ? parecer.findings.filter((a) => a.severity === 'required' && (!carta.alteradoDepoisDoParecer || dePe.has(a.id)))
                  : []
              const bloqueadoNoParecer = parecer.verdict === 'blocked' ? parecer.findings.filter((a) => a.severity === 'required') : []
              const nota = carta.nota

              if (required.length || nota) {
                if (semOrcamento()) return delegarContinuacao({ ...payload, faseCiclo: 'revisar', carta }, cicloAtual)
                const rodada = carta.rodada + 1
                let texto = carta.texto
                const resolvidos = new Set<string>()
                const motivos = new Map<string, string>()
                for (const achado of bloqueadoNoParecer) motivos.set(achado.id, 'o auditor bloqueou o capítulo (impasse estrutural)')

                const todos = [...required.map((a) => a.id), ...(nota ? ['AUTOR'] : [])]
                let pendentes = todos
                let descartes: string[] = []
                const avisosDeTamanho: string[] = []
                for (let tentativa = 1; tentativa <= 2 && pendentes.length; tentativa++) {
                  const achados = required.filter((a) => pendentes.includes(a.id))
                  const { valor: revisao } = await chamarEstruturadoInngest({
                    step,
                    contarPasso,
                    sessaoId,
                    inngestRunId: runId,
                    livro,
                    tipo: 'capitulo',
                    identidade: {
                      run: sessaoId,
                      step: `revisar${w}`,
                      efeito: `revisar:tentativa-${tentativa}`,
                      rodada: carta.rodada,
                      papel: papelDoRevisor(achados, nota, tentativa),
                    },
                    stepId: `revisar${w}-r${carta.rodada}-t${tentativa}`,
                    prompt: pedidoRevisor({
                      dossie,
                      candidato: texto,
                      achados,
                      ids: pendentes,
                      minimoDaFaixa: faixa.min,
                      nota,
                      historico: carta.historicoCiclo,
                      tentativa,
                      descartes,
                    }),
                    schema: revisaoSchema,
                  })
                  const resultado = aplicarRevisaoPura(revisao, texto, pendentes, faixa.min, { idioma: idiomaDoDossie(dossie), baseFormal: configBaseFormalDoDossie(dossie) })
                  const bloqueios = revisao.blockers.map((b) => ({ id: b.split(':', 1)[0]!, motivo: b.slice(b.indexOf(':') + 1).trim() }))
                  for (const { id, motivo } of bloqueios) if (pendentes.includes(id) && motivo) motivos.set(id, `bloqueio do revisor: ${motivo}`)
                  // Nota do autor coberta pelas edições dos achados: cumprida, não vira pendência (livro/revisao.ts).
                  for (const id of idsCobertosPelaRevisao(revisao, nota)) {
                    resolvidos.add(id)
                    motivos.delete(id)
                  }
                  descartes = resultado.descartadas.map((d) => `${d.findingId}: ${d.motivo}`)
                  if (resultado.tamanho.aviso) avisosDeTamanho.push(`Capítulo ${capitulo}, rodada ${rodada}: ${resultado.tamanho.aviso} (aviso do motor, não recusa; Bun, registro.js:76-105).`)
                  if (resultado.tamanho.valido) {
                    texto = resultado.texto
                    for (const a of resultado.aplicadas) resolvidos.add(a.findingId)
                    pendentes = resultado.pendentesObrigatorios.filter((id) => !resolvidos.has(id))
                  } else {
                    descartes = [...descartes, ...resultado.aplicadas.map((a) => `${a.findingId}: ${resultado.tamanho.motivo ?? 'trava de tamanho'}`)]
                    for (const a of resultado.aplicadas) motivos.set(a.findingId, resultado.tamanho.motivo ?? 'trava de tamanho')
                    pendentes = pendentes.filter((id) => !resolvidos.has(id) && !revisao.blockers.some((b) => b.startsWith(`${id}:`) && b.slice(id.length + 1).trim()))
                  }
                  for (const d of resultado.descartadas) if (!resolvidos.has(d.findingId)) motivos.set(d.findingId, d.motivo)
                }

                const mudou = texto !== carta.texto
                const achadosDaRodada = [...required, ...bloqueadoNoParecer]
                const resumoRodada = `Rodada ${rodada}: ${achadosDaRodada
                  .filter((a) => a.severity === 'required')
                  .map((a) => {
                    const status = resolvidos.has(a.id) ? 'editado' : `pendente (${motivos.get(a.id) ?? 'não aplicado'})`
                    const resumo = a.issue.length > 140 ? `${a.issue.slice(0, 140)}…` : a.issue
                    return `${a.id} [${a.basis}, ${status}]: ${resumo}`
                  })
                  .join(' | ')}`
                const historicoCiclo = [...(carta.historicoCiclo ?? []), resumoRodada].slice(-6)
                contarPasso()
                const resumoRevisao = await step.run(`gravar-revisao${w}-r${rodada}`, async () => {
                  if (mudou) await exigirDonaAtiva(sessaoId, livro, 'capitulo', runId)
                  const arquivoRascunho = mudou ? await gravarRascunho(livro, capitulo, rodada, texto) : carta.arquivoTexto
                  const novaCarta: Carta = {
                    ...carta,
                    texto,
                    rodada,
                    noCiclo: carta.noCiclo + 1,
                    nota: undefined,
                    pendencias: pendenciasDe(achadosDaRodada, nota, resolvidos, motivos),
                    alteradoDepoisDoParecer: texto !== (carta.auditado ?? carta.texto),
                    semEdicao: !mudou,
                    historicoCiclo,
                    ...(arquivoRascunho ? { arquivoTexto: arquivoRascunho } : {}),
                    arquivos: mudou && arquivoRascunho ? unir(carta.arquivos, arquivoRascunho) : carta.arquivos,
                  }
                  const estadoAtualizado: PayloadCapitulo = {
                    ...payload,
                    ...(avisosDeTamanho.length ? { avisos: [...(payload.avisos ?? []), ...avisosDeTamanho] } : {}),
                    fase: 'ciclo',
                    faseCiclo: 'reauditar',
                    carta: novaCarta,
                  }
                  await salvarCheckpoint(sessaoId, estadoAtualizado, { ciclo: cicloAtual, inngestRunId: runId })
                  return resumirCheckpointParaStep(estadoAtualizado)
                })
                payload = await hidratarCheckpoint(sessaoId, livro, resumoRevisao)
                carta = payload.carta!
              }
              faseCiclo = 'reauditar'
            }

            if (faseCiclo === 'reauditar') {
              if (semOrcamento()) return delegarContinuacao({ ...payload, faseCiclo: 'reauditar', carta }, cicloAtual)
              await executarAuditoria('reauditar')
            }

            if (fimDoCiclo(carta, payload.modo ?? 'supervisionado')) break
            faseCiclo = 'revisar'
          }

          // Modo autônomo: autopromove quando aprovado limpo e dentro da faixa; tenta 1 reescrita limpa se falhar ou ficar fora da faixa sem blocked.
          if (payload.modo === 'autonomo') {
            // Aprovado limpo que segue curto depois da única expansão: para e espera o autor (mínimo firme).
            // Texto não aprovado não entra aqui.
            const curtoDepoisDaExpansao =
              aprovadoMasCurto(carta, faixa) &&
              (payload.expansoes ?? 0) >= TETO_EXPANSOES &&
              conferirBaseFormalDoDossie(carta.texto, dossie).length === 0
            // Passo 3 do PLANO-PROSA-VIVA: achado de voz que sobra depois do teto de rodadas não reescreve o capítulo do zero.
            // Se o texto está na faixa e limpo na base formal, é aceito com a pendência de voz à vista do autor (avisos e relatório).
            const palavrasAgora = contarPalavras(carta.texto)
            const pendenciasDeVoz =
              sobraSoAchadoDeVoz(carta) &&
              !carta.alteradoDepoisDoParecer &&
              palavrasAgora >= minimoAceitoAutonomo(faixa.min) &&
              palavrasAgora <= maximoAceitoAutonomo(faixa.max) &&
              conferirBaseFormal(carta.texto, idiomaDoDossie(dossie), undefined, configBaseFormalDoDossie(dossie)).length === 0
                ? avisosDePendenciaDeVoz(capitulo, carta)
                : []
            // Mínimo firme (decisão do autor, 09/12/2026): aprovado que segue abaixo do mínimo depois da expansão não se
            // autopromove; para e espera o autor, com o tamanho à vista.
            if (curtoDepoisDaExpansao) {
              const avisoCurto = avisoAbaixoDoMinimo(capitulo, contarPalavras(carta.texto), faixa, cenas)
              const esperaCurto = montarEspera(capitulo, faixa, [...payload.avisos, avisoCurto], carta, reescritasAtuais)
              const estadoCurto: PayloadCapitulo = {
                ...payload,
                fase: 'esperando_autor',
                faseCiclo: undefined,
                avisos: [...payload.avisos, avisoCurto],
                carta,
                espera: esperaCurto,
              }
              contarPasso()
              await step.run(`marcar-esperando-autor-curto${w}`, () => marcarEsperandoAutor(sessaoId, estadoCurto, cicloAtual, runId))
              await notificarSeNecessario()
              return { sessaoId, livro, capitulo, estado: 'esperando_autor', ciclo: cicloAtual, espera: esperaCurto }
            }
            if (aprovadoParaAutopromocao(carta, faixa, idiomaDoDossie(dossie), configBaseFormalDoDossie(dossie)) || pendenciasDeVoz.length) {
              // Calibração (Passo 3 do PLANO-PROSA-VIVA): o primeiro capítulo de cada narrador, depois de aprovado pelo ciclo, espera o
              // aceite do autor em vez de autopromover, pelo mesmo estado `esperando_autor` e pela mesma decisão do modo supervisionado.
              // Com o escritor lendo o livro, esse capítulo vira a referência dos seguintes. `calibracaoPorNarrador: false` no livro.json desliga.
              contarPasso()
              const calibracao = await step.run(`calibracao${w}`, () => capituloDeCalibracao(livro, capitulo))
              if (calibracao.calibrar) {
                const avisoCalibracao = `Calibração: ${capitulo} é o primeiro capítulo do narrador "${calibracao.pov}"; aprovado pelo ciclo, espera o seu aceite antes de o encadeamento seguir (desligue com "calibracaoPorNarrador": false no livro.json).`
                const esperaCalibracao = montarEspera(capitulo, faixa, [...payload.avisos, avisoCalibracao, ...pendenciasDeVoz], carta, reescritasAtuais)
                const estadoCalibracao: PayloadCapitulo = {
                  ...payload,
                  fase: 'esperando_autor',
                  faseCiclo: undefined,
                  avisos: [...payload.avisos, avisoCalibracao, ...pendenciasDeVoz],
                  carta,
                  espera: esperaCalibracao,
                }
                contarPasso()
                await step.run(`marcar-esperando-autor-calibracao${w}`, () => marcarEsperandoAutor(sessaoId, estadoCalibracao, cicloAtual, runId))
                await notificarSeNecessario()
                return { sessaoId, livro, capitulo, estado: 'esperando_autor', ciclo: cicloAtual, espera: esperaCalibracao }
              }
              const registro = await registrarNoAceite(carta, w)
              contarPasso()
              const resultado = await step.run(`promover-automatico${w}`, async () => {
                await exigirDonaAtiva(sessaoId, livro, 'capitulo', runId)
                const palavras = contarPalavras(carta.texto)
                const avisosFinais = [...payload.avisos, ...pendenciasDeVoz]
                if (palavras < faixa.min) {
                  avisosFinais.push(avisoAbaixoDoMinimo(capitulo, palavras, faixa, cenas))
                }
                if (palavras > faixa.max) {
                  avisosFinais.push(
                    `Extensão acima do máximo nominal (${palavras} palavras; faixa ${faixa.min}–${faixa.max}, aceita até o máximo +40% (${maximoAceitoAutonomo(faixa.max)})).`,
                  )
                }
                const opcionais = await gravarOpcionaisEmAberto(livro, capitulo, carta.texto, carta.arquivos ?? [])
                if (opcionais) avisosFinais.push(avisoOpcionais(capitulo, opcionais))
                if (registro.aviso) avisosFinais.push(registro.aviso)
                const fatosNovos = await gravarFatosNovos(livro, capitulo, registro.continuidade)
                const { commit, arquivo } = await promoverNoLivro(
                  livro,
                  capitulo,
                  carta.texto,
                  registro.continuidade,
                  unir(unir(carta.arquivos, opcionais?.arquivo), fatosNovos),
                  registro.origem,
                )
                const pendentes = await revisoesPendentes(livro, capitulo)
                const res: ResultadoDoCapitulo = {
                  decisao: 'aceitar',
                  palavras,
                  commit,
                  arquivo,
                  avisos: avisosFinais,
                  promovidoAutomaticamente: true,
                  ...(opcionais ? { opcionaisEmAberto: opcionais.quantidade } : {}),
                  ...(reescritasAtuais > 0 ? { reescritas: reescritasAtuais } : {}),
                  ...(pendentes.length ? { revisaoPendente: pendentes } : {}),
                }
                const finalPayload: PayloadCapitulo = {
                  ...payload,
                  fase: 'concluido',
                  faseCiclo: undefined,
                  avisos: avisosFinais,
                  carta,
                  espera: undefined,
                  resultado: res,
                }
                await marcarConcluido(sessaoId, 'concluido', finalPayload, runId)
                return res
              })
              await notificarSeNecessario()
              return resultado
            }

            // `reescritas` conta toda nova escrita (ids de step e nomes de arquivo únicos); `expansoes` é a parte
            // que só desenvolveu um texto aprovado e curto. Teto separado: 2 reescritas do zero + 2 expansões.
            const expansoesFeitas = payload.expansoes ?? 0
            const reescritasDoZero = reescritasAtuais - expansoesFeitas
            const expandir = aprovadoMasCurto(carta, faixa) && expansoesFeitas < TETO_EXPANSOES
            // Texto aprovado que segue curto depois das expansões não volta para o zero: já parou para o autor acima.
            const reescrever = !aprovadoMasCurto(carta, faixa) && carta.parecer?.verdict !== 'blocked' && reescritasDoZero < TETO_REESCRITAS
            if (cicloAtual === 0 && (expandir || reescrever)) {
              const proximaReescrita = reescritasAtuais + 1
              const diagnostico = montarDiagnosticoReescrita(carta, faixa, idiomaDoDossie(dossie), cenas, configBaseFormalDoDossie(dossie))
              const proximo: PayloadCapitulo = {
                ...payload,
                fase: 'reescrita',
                faseCiclo: undefined,
                reescritas: proximaReescrita,
                diagnosticoReescrita: diagnostico,
                modoReescrita: expandir ? 'expansao' : undefined,
                ...(expandir ? { expansoes: expansoesFeitas + 1 } : {}),
                carta,
              }
              contarPasso()
              await step.run(`preparar-reescrita-w${proximaReescrita}`, () =>
                salvarCheckpoint(sessaoId, proximo, { ciclo: cicloAtual, inngestRunId: runId }),
              )
              payload = proximo
              continue
            }
          }

          if (payload.modo === 'autonomo') {
            const veredito = carta.parecer?.verdict ?? 'revise'
            const pendentes = (carta.parecer?.findings ?? [])
              .filter((a) => a.severity === 'required')
              .map((a) => `${a.id}: ${a.issue}`)
            const palavras = contarPalavras(carta.texto)
            throw new Error(
              `Capítulo ${capitulo} não aprovado limpo no modo autônomo após ${reescritasAtuais} reescrita(s) e ${carta.rodada} rodada(s) ` +
                `(veredito=${veredito}, palavras=${palavras}/${faixa.min}-${faixa.max}` +
                `${pendentes.length ? `, required=${pendentes.join(' | ')}` : ''}` +
                `${carta.pendencias.length ? `, pendencias=${carta.pendencias.map((p) => `${p.id}: ${p.motivo}`).join(' | ')}` : ''}).`,
            )
          }

          const espera = montarEspera(capitulo, faixa, payload.avisos, carta, reescritasAtuais)
          const estadoEspera: PayloadCapitulo = {
            ...payload,
            fase: 'esperando_autor',
            faseCiclo: undefined,
            carta,
            espera,
          }
          contarPasso()
          await step.run(`marcar-esperando-autor${w}`, () => marcarEsperandoAutor(sessaoId, estadoEspera, cicloAtual, runId))
          await notificarSeNecessario()
          return { sessaoId, livro, capitulo, estado: 'esperando_autor', ciclo: cicloAtual, espera }
        }
      }

      if (payload.fase === 'esperando_autor') {
        contarPasso()
        await step.run('marcar-esperando-autor', () => marcarEsperandoAutor(sessaoId, payload, cicloAtual, runId))
        await notificarSeNecessario()
        return { sessaoId, livro, capitulo, estado: 'esperando_autor', ciclo: cicloAtual, espera: payload.espera }
      }
      if (payload.fase === 'concluido') {
        const estadoFinal = payload.resultado?.decisao === 'descartar' ? 'descartado' : 'concluido'
        contarPasso()
        await step.run('marcar-concluido', () => marcarConcluido(sessaoId, estadoFinal, payload, runId))
        await notificarSeNecessario()
        return payload.resultado
      }
      throw new ExecucaoInterrompidaError(`Fase inesperada para sessão ${sessaoId}: ${payload.fase}`)
    },
  )
}
