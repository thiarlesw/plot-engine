// Chamada direta de um papel aos modelos de CLI, por trás do recibo, com a validação da
// resposta e um único pedido de correção.
//
// Contrato de geração estruturada e texto livre:
// - anexa `INSTRUCAO_DE_SAIDA` ao pedido do usuário;
// - extrai o JSON da resposta (cerca ```json, texto em volta) e valida com Zod fora do `step.run`;
// - aplica timeout por papel (20 minutos; 45 minutos na revisão de ato) somente após obter a vaga;
// - grava o recibo bruto logo após a chamada paga; resposta inválida é marcada com `invalidarRecibo`
//   e nunca é reaproveitada, permitindo um único reenvio com o erro anexado (`<efeito>:reenvio`).
import type { z } from 'zod'
import { instrucoesAuditor } from '../papeis/auditor'
import { instrucoesAuditorFactual } from '../papeis/auditor-factual'
import { instrucoesAuditorVoz } from '../papeis/auditor-voz'
import { instrucoesEscritor, instrucoesEscritorUnica } from '../papeis/escritor'
import { instrucoesIntimidade, instrucoesIntimidadeAgente } from '../papeis/intimidade'
import { instrucoesRegistrador } from '../papeis/registrador'
import { instrucoesRevisor } from '../papeis/revisor'
import { instrucoesRevisorDeAto } from '../papeis/revisor-de-ato'
import { agySegundoLeitorModel } from '../models/agy'
import { claudeOpusAltoModel, claudeOpusMedioModel, claudeSonnetMedioModel } from '../models/claude'
import { chamadasDeCliEmCurso, type CliModel } from '../models/cli-model'
import { registrarMarcasNoLog, type RegistradorDeLog } from '../models/indisponibilidade'
import { pagarUmaVez, procurarRecibo, type PedidoPago } from '../recibo'
import { settingsRevisorDeAto } from './livro'

export { chamadasDeCliEmCurso }

export const INSTRUCAO_DE_SAIDA = '\n\nResponda só com o JSON no formato descrito na seção de entrega das suas instruções.'

/** Ferramentas da intimidade em modo agente: leitura e Edit, sem Write. */
export const FERRAMENTAS_DA_INTIMIDADE = 'Read,Grep,Glob,Edit'
/** O revisor de ato só lê: sem Write, Edit nem Bash. */
export const FERRAMENTAS_DO_REVISOR_DE_ATO = 'Read,Grep,Glob'

export const CLI_TIMEOUT_PADRAO_MS = 20 * 60 * 1000
export const CLI_TIMEOUT_REVISAO_DE_ATO_MS = 45 * 60 * 1000

export type Papel =
  | 'escritor'
  | 'auditor'
  | 'auditor-factual'
  | 'auditor-factual-fallback'
  | 'auditor-voz'
  | 'revisor'
  | 'revisor-leve'
  | 'revisor-forte'
  | 'intimidade'
  | 'revisor-de-ato'
  | 'segundo-leitor-de-ato'
  | 'registrador'
export type Identidade = Omit<PedidoPago, 'prompt' | 'papel'> & { papel: Papel }

export type DescritorDePapel = {
  papel: Papel
  modelo: CliModel
  instrucoes: string
  timeoutMs: number
}

export const PAPEIS: Record<Papel, DescritorDePapel> = {
  escritor: {
    papel: 'escritor',
    modelo: claudeOpusAltoModel,
    instrucoes: instrucoesEscritor,
    timeoutMs: CLI_TIMEOUT_PADRAO_MS,
  },
  // Hoje só a releitura da revisão de ato (aplicar-revisao-ato.ts): confere se a correção entrou e não quebrou nada.
  // Sonnet medium desde 10/12/2026, teste do autor por cota: era o passo mais caro do ato (US$ 0,93 por chamada em Opus high);
  // o auditor factual em Sonnet não teve chamada descartada (43/0). Se deixar passar correção que estragou a voz, volta a Opus medium.
  auditor: {
    papel: 'auditor',
    modelo: claudeSonnetMedioModel,
    instrucoes: instrucoesAuditor,
    timeoutMs: CLI_TIMEOUT_PADRAO_MS,
  },
  // Especialista A: verdade factual, plano, cânone e continuidade em Claude Sonnet medium (zero agy em capítulo).
  'auditor-factual': {
    papel: 'auditor-factual',
    modelo: claudeSonnetMedioModel,
    instrucoes: instrucoesAuditorFactual,
    timeoutMs: CLI_TIMEOUT_PADRAO_MS,
  },
  // Contingência mantida para compatibilidade de chamadas legadas.
  'auditor-factual-fallback': {
    papel: 'auditor-factual-fallback',
    modelo: claudeSonnetMedioModel,
    instrucoes: instrucoesAuditorFactual,
    timeoutMs: CLI_TIMEOUT_PADRAO_MS,
  },
  // Especialista B: Afinador de Voz & Ritmo em Claude Opus medium (teto duro de 6 required no código).
  'auditor-voz': {
    papel: 'auditor-voz',
    modelo: claudeOpusMedioModel,
    instrucoes: instrucoesAuditorVoz,
    timeoutMs: CLI_TIMEOUT_PADRAO_MS,
  },
  revisor: {
    papel: 'revisor',
    modelo: claudeOpusMedioModel,
    instrucoes: instrucoesRevisor,
    timeoutMs: CLI_TIMEOUT_PADRAO_MS,
  },
  // Correção pequena (08/12/2026, M8): mesmas instruções do revisor, agora em Opus medium para que nenhuma frase de prosa
  // seja escrita ou editada em Sonnet. Quem vai para ele decide livro/correcao-pequena.ts.
  'revisor-leve': {
    papel: 'revisor-leve',
    modelo: claudeOpusMedioModel,
    instrucoes: instrucoesRevisor,
    timeoutMs: CLI_TIMEOUT_PADRAO_MS,
  },
  // Regressões, unresolved e tentativa 2: mesmas instruções do revisor, em Opus high (como o auditor).
  'revisor-forte': {
    papel: 'revisor-forte',
    modelo: claudeOpusAltoModel,
    instrucoes: instrucoesRevisor,
    timeoutMs: CLI_TIMEOUT_PADRAO_MS,
  },
  intimidade: {
    papel: 'intimidade',
    modelo: claudeOpusMedioModel,
    instrucoes: instrucoesIntimidade,
    timeoutMs: CLI_TIMEOUT_PADRAO_MS,
  },
  'revisor-de-ato': {
    papel: 'revisor-de-ato',
    modelo: claudeOpusAltoModel,
    instrucoes: instrucoesRevisorDeAto,
    timeoutMs: CLI_TIMEOUT_REVISAO_DE_ATO_MS,
  },
  // Segundo leitor (10/12/2026): as mesmas instruções e o mesmo pedido do revisor de ato, lidos por outra família de modelo
  // (agy), que acha o que o Claude não vê. Só lê (`ajustesDoAgy`) e é bônus: se falhar, o ato segue só com o parecer do Claude.
  'segundo-leitor-de-ato': {
    papel: 'segundo-leitor-de-ato',
    modelo: agySegundoLeitorModel,
    instrucoes: instrucoesRevisorDeAto,
    timeoutMs: CLI_TIMEOUT_REVISAO_DE_ATO_MS,
  },
  registrador: {
    papel: 'registrador',
    modelo: claudeSonnetMedioModel,
    instrucoes: instrucoesRegistrador,
    timeoutMs: CLI_TIMEOUT_PADRAO_MS,
  },
}

export function descreverPapel(papel: Papel): DescritorDePapel {
  return PAPEIS[papel]
}

/**
 * Tira a cerca de código que envolve a resposta inteira (```, ```markdown, ```json...). Só vale quando a
 * resposta é um único bloco cercado: cerca no meio da prosa, ou mais de um bloco, não se mexe.
 */
export function removerCercaExterna(texto: string): string {
  const achado = texto.trim().match(/^```[\w-]*[ \t]*\r?\n([\s\S]*?)\r?\n```$/)
  return achado && !achado[1]!.includes('```') ? achado[1]! : texto
}

export type OpcoesDeGeracao = {
  providerOptions?: {
    plot?: {
      cwd?: string
      sessionId?: string
      resumeSessionId?: string
      forkSession?: boolean
      esforcoEscritor?: 'medium' | 'high'
      agenteEscritor?: { diretorioLivro: string; settings: string }
      formaEscritor?: 'agente' | 'unica'
    }
    [chave: string]: unknown
  }
  abortSignal?: AbortSignal
}

/** Chama diretamente `modelo.gerar` com as instruções do papel e timeout após obter a vaga. */
export async function gerarTextoDoPapel(papel: Papel, prompt: string, opcoes: OpcoesDeGeracao = {}): Promise<string> {
  return (await gerarRespostaDoPapel(papel, prompt, opcoes)).texto
}

/** Como `gerarTextoDoPapel`, mas devolve também o consumo real que a CLI informou, para o recibo. */
export async function gerarRespostaDoPapel(papel: Papel, prompt: string, opcoes: OpcoesDeGeracao = {}): Promise<{ texto: string; consumo?: unknown }> {
  const descritor = descreverPapel(papel)
  const plot = opcoes.providerOptions?.plot
  const cwd = plot?.cwd
  const sessionId = plot?.sessionId
  const resumeSessionId = plot?.resumeSessionId
  const forkSession = plot?.forkSession
  const modelo =
    papel === 'escritor' && plot?.esforcoEscritor
      ? plot.esforcoEscritor === 'high'
        ? claudeOpusAltoModel
        : claudeOpusMedioModel
      : descritor.modelo
  // Escritor e intimidade rodam como agente cercado quando a chamada traz a pasta de trabalho (modo `agente`, o padrão).
  // A intimidade só lê e edita: sem Write, para não trocar o arquivo inteiro (Passo 3 do PLANO-PROSA-VIVA).
  const comAgente = (papel === 'escritor' || papel === 'intimidade') && plot?.agenteEscritor && plot.formaEscritor !== 'unica'
  // Revisor de ato: agente só de leitura na pasta do livro. O contrato de quem chama é o mesmo de quando o papel rodava no agy:
  // `providerOptions.plot.cwd` com a raiz do livro; sem ela a chamada falha em vez de rodar sem pasta.
  if ((papel === 'revisor-de-ato' || papel === 'segundo-leitor-de-ato') && !cwd) {
    throw new Error('O revisor de ato precisa da pasta do livro como pasta de trabalho (cwd); a chamada não a trouxe')
  }
  const agente = papel === 'revisor-de-ato' && cwd
    ? { addDir: cwd, settings: await settingsRevisorDeAto(cwd), ferramentas: FERRAMENTAS_DO_REVISOR_DE_ATO }
    : comAgente && plot?.agenteEscritor
    ? {
        addDir: plot.agenteEscritor.diretorioLivro,
        settings: plot.agenteEscritor.settings,
        ...(papel === 'intimidade' ? { ferramentas: FERRAMENTAS_DA_INTIMIDADE } : {}),
      }
    : undefined
  const instrucoes =
    papel === 'escritor' && plot?.formaEscritor === 'unica'
      ? instrucoesEscritorUnica
      : papel === 'intimidade' && agente
        ? instrucoesIntimidadeAgente
        : descritor.instrucoes
  const resposta = await modelo.gerar({
    systemPrompt: instrucoes,
    prompt,
    abortSignal: opcoes.abortSignal,
    timeoutMs: descritor.timeoutMs,
    ...(cwd !== undefined ? { cwd } : {}),
    ...(sessionId !== undefined ? { sessionId } : {}),
    ...(resumeSessionId !== undefined ? { resumeSessionId } : {}),
    ...(forkSession !== undefined ? { forkSession } : {}),
    ...(agente ? { agente } : {}),
  })
  if (!resposta.texto.trim()) throw new Error(`Resposta vazia do papel ${papel}`)
  return { texto: resposta.texto, ...(resposta.consumo === undefined ? {} : { consumo: resposta.consumo }) }
}

/** Chamada de texto livre por trás do recibo, devolvendo o texto bruto e a chave do recibo. */
export async function chamarTextoBruto(
  logger: RegistradorDeLog | undefined,
  identidade: Identidade,
  prompt: string,
  opcoes: OpcoesDeGeracao = {},
): Promise<{ texto: string; chave: string; doRecibo: boolean }> {
  const rodar = () => pagarUmaVez({ ...identidade, prompt }, () => gerarRespostaDoPapel(identidade.papel, prompt, opcoes))
  return logger ? rodar().finally(() => registrarMarcasNoLog(logger)) : rodar()
}

/** Extrai objeto JSON de texto puro, cerca ```json ou resposta com texto em volta. */
export function extrairObjetoJson(texto: string): unknown {
  const semCerca = removerCercaExterna(texto.trim())
  const inicio = semCerca.indexOf('{')
  const fim = semCerca.lastIndexOf('}')
  if (inicio >= 0 && fim > inicio) {
    try {
      return JSON.parse(semCerca.slice(inicio, fim + 1))
    } catch {
      // Tenta blocos cercados abaixo se houver chaves soltas fora do JSON.
    }
  }
  for (const bloco of texto.matchAll(/```(?:json)?[ \t]*\r?\n([\s\S]*?)\r?\n```/gi)) {
    const conteudo = bloco[1]?.trim()
    if (!conteudo) continue
    const i = conteudo.indexOf('{')
    const f = conteudo.lastIndexOf('}')
    if (i < 0 || f <= i) continue
    try {
      return JSON.parse(conteudo.slice(i, f + 1))
    } catch {
      // segue para o próximo bloco
    }
  }
  return undefined
}

/** Por que o texto bruto não virou o objeto esperado, em uma frase para o modelo e para quem lê o erro. */
function motivoDaRecusa(texto: string, schema: z.ZodType): string {
  const bruto = extrairObjetoJson(texto)
  if (bruto === undefined) {
    const inicio = texto.indexOf('{')
    const fim = texto.lastIndexOf('}')
    return inicio < 0 || fim <= inicio ? 'A resposta não contém um JSON.' : 'A resposta não é um JSON válido.'
  }
  const lido = schema.safeParse(bruto)
  if (lido.success) return 'A resposta não pôde ser lida como o JSON esperado.'
  const problemas = lido.error.issues.slice(0, 8).map((i) => `${i.path.join('.') || 'raiz'}: ${i.message}`)
  return `O JSON não bate com o formato pedido (${problemas.join('; ')}).`
}

/**
 * Reenvio depois de resposta recusada. Com `anterior`, o modelo recebe a própria resposta e conserta só a forma: sem ela,
 * o reenvio virava um parecer novo e podia largar achados junto com o erro de formato (auditoria do beta, 09/12/2026).
 */
export function pedidoComErro(prompt: string, erros: string[], anterior?: string): string {
  const base = `${prompt}\n\n# Erro na resposta anterior\n\nO motor recusou a sua resposta anterior:\n${erros.map((e) => `- ${e}`).join('\n')}`
  if (anterior === undefined) return `${base}\n\nResponda de novo, só com o JSON no formato pedido, corrigindo isso.`
  return `${base}\n\n# Sua resposta anterior\n\n${anterior}\n\nDevolva a mesma resposta só com a forma corrigida, no JSON pedido: mantenha o veredito, todos os achados e o conteúdo de cada um.`
}

/** Valida texto bruto contra schema Zod e conferência literária, sem gravar nem pagar nada. */
export function avaliarRespostaEstruturada<T>(
  texto: string,
  schema: z.ZodType<T>,
  conferir?: (valor: T) => string[],
): { valor: T } | { erros: string[] } {
  const objeto = extrairObjetoJson(texto)
  if (objeto === undefined) return { erros: [motivoDaRecusa(texto, schema)] }
  const lido = schema.safeParse(objeto)
  if (!lido.success) {
    const problemas = lido.error.issues.slice(0, 8).map((i) => `${i.path.join('.') || 'raiz'}: ${i.message}`)
    return { erros: [`O JSON não bate com o formato pedido (${problemas.join('; ')}).`] }
  }
  const erros = conferir?.(lido.data) ?? []
  return erros.length ? { erros } : { valor: lido.data }
}

/**
 * Executa a chamada paga estruturada anexando `INSTRUCAO_DE_SAIDA`, grava o recibo bruto
 * e NÃO valida o conteúdo (a validação roda fora do `step.run`).
 */
export async function pagarChamadaEstruturada(
  logger: RegistradorDeLog | undefined,
  identidade: Identidade,
  prompt: string,
  opcoes: OpcoesDeGeracao = {},
): Promise<{ texto: string; chave: string }> {
  const promptFinal = `${prompt}${INSTRUCAO_DE_SAIDA}`
  const rodar = () =>
    pagarUmaVez({ ...identidade, prompt: promptFinal }, () => gerarRespostaDoPapel(identidade.papel, promptFinal, opcoes))
  const pago = await (logger ? rodar().finally(() => registrarMarcasNoLog(logger)) : rodar())
  return { texto: pago.texto, chave: pago.chave }
}

/**
 * Retomada: se a primeira resposta guardada é inválida e o reenvio dela já foi pago e vale,
 * devolve o reenvio sem pagar nenhuma chamada nova.
 */
export async function procurarReenvioEstruturadoValido<T>(args: {
  identidade: Identidade
  prompt: string
  schema: z.ZodType<T>
  conferir?: (valor: T) => string[]
}): Promise<{ texto: string; chave: string } | undefined> {
  const { identidade, prompt, schema, conferir } = args
  const guardada = await procurarRecibo({ ...identidade, prompt: `${prompt}${INSTRUCAO_DE_SAIDA}` })
  if (!guardada || guardada.valido) return undefined
  const ruim = avaliarRespostaEstruturada(guardada.texto, schema, conferir)
  if (!('erros' in ruim)) return undefined
  const promptReenvio = `${pedidoComErro(prompt, ruim.erros, guardada.texto)}${INSTRUCAO_DE_SAIDA}`
  const reenvio = await procurarRecibo({ ...identidade, efeito: `${identidade.efeito}:reenvio`, prompt: promptReenvio })
  if (!reenvio?.valido) return undefined
  const lido = avaliarRespostaEstruturada(reenvio.texto, schema, conferir)
  return 'valor' in lido ? { texto: reenvio.texto, chave: reenvio.chave } : undefined
}
