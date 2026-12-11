// Revisão de ato no Inngest: o revisor (Opus pelo claude, só leitura; era o agy até 09/12/2026) lê o ato ou o livro inteiro
// com cwd preso à raiz do livro, e devolve um parecer em Markdown. Com `aplicar: true`, depois que o Claude termina de
// aplicar, o agy lê o mesmo ato como segundo leitor (inngest/segundo-leitor-de-ato.ts), e o ato conclui com ou sem ele. O motor confere citações fora do
// step pago e grava/comita o parecer em pareceres/atos/<ato>.md.
// Quando `aplicar: true`, também aplica os achados `Gravidade: erro` nos capítulos afetados (revisor +
// auditor integral + conferência global de continuidade) e, no `ato: "livro"`, exige releitura limpa
// pelo revisor até o teto de voltas (`TETO_VOLTAS_PORTAO_FINAL`).
import { TENTATIVAS_POR_STEP } from './repeticao'
import { eventType } from 'inngest'
import { z } from 'zod'
import { chamarTextoBruto, removerCercaExterna } from '../livro/chamada'
import { conferirFontesDoDossie } from '../livro/conferencia'
import {
  AtoInexistente,
  capitulosDoAto,
  cartaDoLivroAteAqui,
  ehRepositorioGit,
  existe,
  gravarParecerDeAto,
  lerLivro,
  marcarAtoRevisado,
  lerTexto,
  pastaDoLivro,
} from '../livro/livro'
import {
  agruparAchadosPorCapitulo,
  conferirDimensoes,
  conferirParecerDeAto,
  dimensoesSubdesenvolvidas,
  extrairAchadosDeAto,
  pedidoRevisorDeAto,
  pedidoRevisorDeAtoComErro,
  resumirAchadosNaoAplicados,
  type AchadoDeAto,
  type ArquivoDoPedido,
} from '../livro/parecer-de-ato'
import { invalidarRecibo, procurarRecibo } from '../recibo'
import {
  aplicarErrosDeAto,
  type CapituloCorrigidoDeAto,
  type PendenciaDeAplicacao,
} from './aplicar-revisao-ato'
import { comCancelamentoDaRun, loggerInngest } from './chamada-estruturada'
import { rodarSegundoLeitorDeAto, type SegundoLeitorDeAto } from './segundo-leitor-de-ato'
import { passoPago } from './espera-de-cota'
import { montarEventoAvancarLivro, notificarEsteiraLivroSePertence } from './eventos-livro'
import {
  ExecucaoInterrompidaError,
  exigirDonaAtiva,
  marcarConcluido,
  marcarEsperandoAutor,
  marcarFalhou,
  reivindicarExecucao,
  salvarCheckpoint,
} from './runs'

export const TETO_VOLTAS_PORTAO_FINAL = 2

const identificador = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]*$/)

export const eventoExecutarRevisaoDeAto = eventType('plot/revisao-de-ato.executar', {
  schema: z.object({
    sessaoId: z.string().min(1),
    livro: identificador,
    ato: identificador,
    aplicar: z.boolean().optional(),
    tetoVoltas: z.number().int().min(1).max(5).optional(),
    livroSessaoId: z.string().min(1).optional(),
    invocadoPorLivro: z.boolean().optional(),
    origem: z.enum(['inicio', 'retomar']).optional(),
    chaveSingleton: z.string().optional(),
  }),
})

export const eventoCancelarRevisaoDeAto = eventType('plot/revisao-de-ato.cancelar', {
  schema: z.object({
    sessaoId: z.string().min(1),
  }),
})

export type CapituloDoPreparo = { id: string; caminho: string; descricao: string }

export type PreparoRevisaoDeAto = {
  livro: string
  ato: string
  titulo?: string
  capitulos: CapituloDoPreparo[]
  referencias: ArquivoDoPedido[]
  avisos: string[]
  /** Idioma do livro (`livro.json`); ausente em run de antes dele existir. */
  idioma?: string
  /**
   * Carta ao escritor do ato fechado antes deste (a do Claude e a do segundo leitor, juntas), para o pedido do revisor e do
   * segundo leitor. Fica no preparo, que é memorizado: o pedido tem de ser o mesmo em todo replay, por causa do recibo.
   */
  cartaAnterior?: string
}

export type RevisadoDeAto = {
  livro: string
  ato: string
  titulo?: string
  capitulos: string[]
  texto: string
  citados: number
  conferidos: number
  avisos: string[]
}

export type EsperaDeRevisaoDeAto = {
  ato: string
  voltas: number
  aprovadoLimpo: false
  arquivo?: string
  commit?: string
  errosRestantes: AchadoDeAto[]
  pendencias: PendenciaDeAplicacao[]
  riscosEGostos: AchadoDeAto[]
  /** Dimensões `underdeveloped` do parecer: impedem o aprovado limpo e esperam o autor (segunda auditoria, achado 2a). */
  dimensoesSubdesenvolvidas?: DimensaoSubdesenvolvida[]
}

type DimensaoSubdesenvolvida = ReturnType<typeof dimensoesSubdesenvolvidas>[number]

export type ResultadoRevisaoDeAto = {
  resultado: 'concluido' | 'bloqueado'
  ato: string
  capitulos: string[]
  arquivo?: string
  commit?: string
  trechosCitados?: number
  trechosConferidos?: number
  bloqueios?: string[]
  avisos?: string[]
  aprovadoLimpo?: boolean
  voltas?: number
  errosEncontrados?: number
  errosAplicados?: number
  capitulosCorrigidos?: CapituloCorrigidoDeAto[]
  pendencias?: PendenciaDeAplicacao[]
  errosRestantes?: AchadoDeAto[]
  riscosEGostos?: AchadoDeAto[]
  /** `risco` que a aplicação corrigiu em ato comum. `errosAplicados` segue sendo só de `erro`. */
  riscosAplicados?: number
  /** Em ato comum a dimensão `underdeveloped` não segura o ato: vai ao relatório final do autor, que a colhe dos pareceres. */
  dimensoesSubdesenvolvidas?: DimensaoSubdesenvolvida[]
  /** O segundo leitor (agy): `feito` ou `indisponivel` com o motivo. Ausente em ato sem `aplicar` e em run de antes dele. */
  segundoLeitor?: SegundoLeitorDeAto
}

type FaseRevisaoDeAto = 'inicio' | 'revisar' | 'gravar' | 'aplicar' | 'segundo_leitor' | 'esperando_autor' | 'concluido'

type PayloadRevisaoDeAto = {
  livro: string
  ato: string
  aplicar?: boolean
  tetoVoltas?: number
  livroSessaoId?: string
  invocadoPorLivro?: boolean
  volta?: number
  fase: FaseRevisaoDeAto
  avisos: string[]
  preparo?: PreparoRevisaoDeAto
  revisado?: RevisadoDeAto
  arquivoParecer?: string
  commitParecer?: string
  achadosMicro?: AchadoDeAto[]
  corrigidos?: CapituloCorrigidoDeAto[]
  pendencias?: PendenciaDeAplicacao[]
  errosEncontradosTotal?: number
  errosAplicadosTotal?: number
  riscosEGostos?: AchadoDeAto[]
  espera?: EsperaDeRevisaoDeAto
  /** O que o Claude fechou (aplicou tudo), guardado enquanto o segundo leitor lê; o resultado final parte dele. */
  resultadoClaude?: ResultadoRevisaoDeAto
  resultado?: ResultadoRevisaoDeAto
  erro?: string
}

type StepTools = {
  run: <T>(id: string, fn: () => Promise<T> | T) => Promise<T>
  waitForEvent: (id: string, opts: { event: string; timeout: Date | string | number; if?: string }) => Promise<unknown>
  sendEvent: (id: string, payload: { name: string; data: Record<string, unknown> }) => Promise<unknown>
}

async function conferirAto(livro: string, ato: string): Promise<
  | { bloqueado: true; resultado: ResultadoRevisaoDeAto }
  | { bloqueado: false; preparo: PreparoRevisaoDeAto }
> {
  const bloqueado = (bloqueios: string[], capitulos: string[] = [], avisos: string[] = []) => ({
    bloqueado: true as const,
    resultado: { resultado: 'bloqueado' as const, ato, capitulos, bloqueios, avisos },
  })

  let recorte: Awaited<ReturnType<typeof capitulosDoAto>>
  let definicao: Awaited<ReturnType<typeof lerLivro>>
  try {
    recorte = await capitulosDoAto(livro, ato)
    definicao = await lerLivro(livro)
  } catch (erro) {
    const e = erro as NodeJS.ErrnoException
    if (erro instanceof AtoInexistente) return bloqueado([erro.message])
    if (e.code === 'ENOENT' || e.code === 'ENOTDIR') return bloqueado([`O livro "${livro}" não tem livro.json.`])
    if (erro instanceof SyntaxError || e.name === 'ZodError') return bloqueado([`O livro.json de "${livro}" não é válido: ${e.message}`])
    throw erro
  }

  const ids = recorte.capitulos.map((c) => c.id)
  const bloqueios: string[] = []
  if (!(await ehRepositorioGit(livro))) {
    bloqueios.push(`A pasta do livro "${livro}" não é um repositório git: o parecer é comitado nele.`)
  }
  const faltando = []
  for (const c of recorte.capitulos) {
    if (!(await existe(livro, c.outputPath).catch(() => false))) faltando.push(c)
  }
  if (faltando.length) {
    bloqueios.push(
      `Capítulos do ato "${ato}" sem manuscrito (outputPath não existe): ${faltando.map((c) => `${c.id} (${c.outputPath})`).join(', ')}.`,
    )
  }
  if (!recorte.capitulos.length) bloqueios.push(`O ato "${ato}" não tem capítulos.`)
  // A aplicação dos erros monta o dossiê de cada capítulo do ato: o que ele lê precisa existir antes do revisor ser pago.
  bloqueios.push(...(await conferirFontesDoDossie(livro, definicao.planejamento, undefined, 'Livro: ')))
  for (const c of recorte.capitulos) {
    const proximo = definicao.capitulos[definicao.capitulos.findIndex((x) => x.id === c.id) + 1]
    bloqueios.push(...(await conferirFontesDoDossie(livro, [], proximo, `Capítulo ${c.id}: `)))
  }
  if (bloqueios.length) return bloqueado(bloqueios, ids)

  // Referências que o revisor lê além dos capítulos. O que não existe fica de fora, com aviso: não impede a revisão.
  const avisos: string[] = []
  const referencias: ArquivoDoPedido[] = []
  const vistos = new Set<string>()
  const juntar = async (caminho: string, descricao: string) => {
    if (vistos.has(caminho)) return
    vistos.add(caminho)
    if (await existe(livro, caminho).catch(() => false)) referencias.push({ caminho, descricao })
    else avisos.push(`Arquivo de referência não encontrado, fora do pedido: ${caminho}`)
  }
  await juntar('CANON.md', 'cânone do livro')
  // O planejamento global do livro, que o dossiê de cada capítulo também lê (segunda auditoria contra o Bun, achado 2c).
  for (const r of definicao.planejamento) await juntar(r.path, `planejamento do livro${r.section ? ` (seção "${r.section}")` : ''}`)
  const capitulosLidos = definicao.capitulos.filter((c) => ids.includes(c.id))
  for (const c of capitulosLidos) for (const r of c.voiceRefs) await juntar(r.path, 'voz')
  for (const c of capitulosLidos) for (const r of c.plan) await juntar(r.path, `plano${r.section ? ` (seções "${r.section}", entre outras)` : ''}`)
  if (await existe(livro, 'continuidade.json').catch(() => false)) {
    referencias.push({ caminho: 'continuidade.json', descricao: 'continuidade acumulada dos capítulos aceitos' })
  }

  // A carta que o escritor leu antes deste ato: o revisor não lê `pareceres/`, então ela vai no pedido. No livro inteiro não vai.
  const primeiro = recorte.capitulos[0]
  const cartaAnterior = ato !== 'livro' && primeiro ? await cartaDoLivroAteAqui(livro, primeiro.order) : undefined

  return {
    bloqueado: false,
    preparo: {
      livro,
      ato,
      ...(recorte.titulo ? { titulo: recorte.titulo } : {}),
      capitulos: recorte.capitulos.map((c) => ({ id: c.id, caminho: c.outputPath, descricao: `capítulo ${c.id}, ${c.title}` })),
      referencias,
      avisos,
      idioma: definicao.idioma,
      ...(cartaAnterior ? { cartaAnterior } : {}),
    },
  }
}

function montarRevisado(preparo: PreparoRevisaoDeAto, texto: string, conferencia: { citados: number; conferidos: number }): RevisadoDeAto {
  return {
    livro: preparo.livro,
    ato: preparo.ato,
    ...(preparo.titulo ? { titulo: preparo.titulo } : {}),
    capitulos: preparo.capitulos.map((c) => c.id),
    texto,
    citados: conferencia.citados,
    conferidos: conferencia.conferidos,
    avisos: preparo.avisos,
  }
}

export function criarFuncaoRevisaoDeAto(inngest: {
  createFunction: (...args: any[]) => any
  send?: (payload: { id?: string; name: string; data: Record<string, unknown> }) => Promise<unknown>
}) {
  return inngest.createFunction(
    {
      id: 'revisao-de-ato',
      // Tentativas só para o desligamento do motor no meio de um step; todo outro erro é definitivo (inngest/repeticao.ts).
      retries: TENTATIVAS_POR_STEP,
      checkpointing: true,
      singleton: {
        key: 'has(event.data.chaveSingleton) ? event.data.chaveSingleton : "revisao-de-ato:" + event.data.livro',
        mode: 'skip',
      },
      concurrency: [
        { scope: 'fn', key: 'event.data.livro', limit: 1 },
        { scope: 'env', key: '"plot-cli-global"', limit: 1 },
      ],
      cancelOn: [
        {
          event: eventoCancelarRevisaoDeAto.name,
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
      triggers: [eventoExecutarRevisaoDeAto],
    },
    async ({
      event,
      step,
      runId,
    }: {
      event: { data: z.infer<typeof eventoExecutarRevisaoDeAto.schema> }
      step: StepTools
      runId: string
    }) => {
      const { sessaoId, livro, ato } = event.data

      const inicial = await step.run('iniciar-ou-retomar', () => reivindicarExecucao(sessaoId, runId))
      const payloadSalvo = (inicial.payload as Partial<PayloadRevisaoDeAto> | undefined) ?? {}
      const aplicar = payloadSalvo.aplicar ?? event.data.aplicar ?? false
      const tetoVoltas = payloadSalvo.tetoVoltas ?? event.data.tetoVoltas ?? (ato === 'livro' ? TETO_VOLTAS_PORTAO_FINAL : 1)
      const invocadoPorLivro = payloadSalvo.invocadoPorLivro ?? event.data.invocadoPorLivro
      let payload: PayloadRevisaoDeAto = {
        livro,
        ato,
        fase: 'inicio',
        avisos: [],
        ...payloadSalvo,
        aplicar,
        tetoVoltas,
        ...(invocadoPorLivro ? { invocadoPorLivro: true } : {}),
        ...(payloadSalvo.livroSessaoId ?? event.data.livroSessaoId
          ? { livroSessaoId: payloadSalvo.livroSessaoId ?? event.data.livroSessaoId }
          : {}),
        volta: payloadSalvo.volta ?? 1,
      }
      const notificarSeNecessario = async () => {
        if (!payload.invocadoPorLivro) {
          await notificarEsteiraLivroSePertence(step, payload.livroSessaoId, livro, sessaoId)
        }
      }

      if (payload.fase === 'concluido') {
        await step.run('marcar-concluido', () => marcarConcluido(sessaoId, 'concluido', payload, runId))
        await notificarSeNecessario()
        return payload.resultado
      }
      if (payload.fase === 'esperando_autor') {
        await step.run('marcar-esperando-autor', () => marcarEsperandoAutor(sessaoId, payload, inicial.ciclo, runId))
        await notificarSeNecessario()
        return { sessaoId, livro, ato, estado: 'esperando_autor', espera: payload.espera }
      }

      // 1. Conferir ato, repositório git e manuscritos.
      if (payload.fase === 'inicio') {
        const conferencia = await step.run('conferir', () => conferirAto(livro, ato))
        if (conferencia.bloqueado) {
          const finalPayload: PayloadRevisaoDeAto = {
            ...payload,
            fase: 'concluido',
            avisos: conferencia.resultado.avisos ?? [],
            resultado: conferencia.resultado,
          }
          await step.run('marcar-bloqueado', () => marcarConcluido(sessaoId, 'concluido', finalPayload, runId))
          await notificarSeNecessario()
          return conferencia.resultado
        }

        const proximo: PayloadRevisaoDeAto = {
          ...payload,
          fase: 'revisar',
          volta: 1,
          avisos: conferencia.preparo.avisos,
          preparo: conferencia.preparo,
          corrigidos: [],
          pendencias: [],
          errosEncontradosTotal: 0,
          errosAplicadosTotal: 0,
          riscosEGostos: [],
        }
        await step.run('salvar-preparo', () => salvarCheckpoint(sessaoId, proximo, { inngestRunId: runId }))
        payload = proximo
      }

      // 2-3. Laço: revisar (revisor de ato) -> gravar parecer -> (se aplicar: corrigir erros -> reler livro no portão final)
      while (payload.fase === 'revisar' || payload.fase === 'gravar' || payload.fase === 'aplicar' || payload.fase === 'segundo_leitor') {
        const volta = payload.volta ?? 1
        const sufixo = volta > 1 ? `-v${volta}` : ''
        const preparo = payload.preparo
        if (!preparo) throw new Error(`Estado da revisão de ato incompleto para sessão ${sessaoId}: preparo ausente`)

        if (payload.fase === 'revisar') {
          // Textos dos capítulos lidos pelo motor (com trava de symlink) para conferir as citações. A leitura e a conferência
          // ficam dentro do step que paga a resposta: no replay (checkpointing + step que falha, como o registrador sem
          // resposta), o código da volta 1 roda de novo depois que a aplicação já regravou os capítulos, e a resposta
          // memorizada da volta 1 conferida contra o texto de agora seria recusada e pagaria um reenvio.
          const lerTextos = () => Promise.all(preparo.capitulos.map((c) => lerTexto(livro, c.caminho)))
          const capitulosValidos = preparo.capitulos.map((c) => c.id)
          const pedido = pedidoRevisorDeAto({
            livro,
            ato,
            titulo: preparo.titulo,
            capitulos: preparo.capitulos,
            referencias: preparo.referencias,
            ...(preparo.idioma ? { idioma: preparo.idioma } : {}),
            ...(preparo.cartaAnterior ? { cartaAnterior: preparo.cartaAnterior } : {}),
            ...(volta > 1 ? { volta } : {}),
          })
          const identidade = {
            run: sessaoId,
            step: 'revisar',
            efeito: `revisar-ato${sufixo}`,
            rodada: volta - 1,
            papel: 'revisor-de-ato' as const,
          }
          const opcoes = { providerOptions: { plot: { cwd: pastaDoLivro(livro) } } }

          // As sete dimensões que o papel pede (porte do Bun, politica.js:2888-2936) valem nos dois modos.
          const conferirResposta = (textoResposta: string, textos: readonly string[]) => {
            const c = conferirParecerDeAto(textoResposta, textos)
            const dimensoes = conferirDimensoes(textoResposta).erros
            if (!aplicar) return { ...c, erros: [...c.erros, ...dimensoes] }
            const ext = extrairAchadosDeAto(textoResposta, { capitulosValidos })
            return { ...c, erros: [...c.erros, ...dimensoes, ...ext.errosEstrutura] }
          }

          let revisado: RevisadoDeAto | undefined

          // Retomada: se a primeira resposta foi inválida e o reenvio já foi pago e vale, usa sem pagar nada de novo.
          const previa = await step.run(`revisar-ato${sufixo}:previo`, async () => {
            const guardada = await procurarRecibo({ ...identidade, prompt: pedido })
            if (!guardada || guardada.valido) return null
            const textos = await lerTextos()
            const ruim = conferirResposta(removerCercaExterna(guardada.texto), textos)
            if (!ruim.erros.length) return null
            const reenvio = await procurarRecibo({
              ...identidade,
              efeito: `revisar-ato${sufixo}:reenvio`,
              prompt: pedidoRevisorDeAtoComErro(pedido, ruim.erros),
            })
            if (!reenvio?.valido) return null
            const textoReenvio = removerCercaExterna(reenvio.texto)
            const lido = conferirResposta(textoReenvio, textos)
            return !lido.erros.length ? montarRevisado(preparo, textoReenvio, lido) : null
          })

          const comCancelamento = <T>(fn: (abortSignal: AbortSignal) => Promise<T>) =>
            comCancelamentoDaRun(sessaoId, livro, 'revisao-de-ato', runId, fn)

          if (previa) {
            revisado = previa
          } else {
            const primeira = await passoPago({ step, stepId: `revisar-ato${sufixo}`, sessaoId, fn: () =>
              comCancelamento(async (abortSignal) => {
                const pago = await chamarTextoBruto(loggerInngest, identidade, pedido, { ...opcoes, abortSignal })
                return { ...pago, conferencia: conferirResposta(removerCercaExterna(pago.texto), await lerTextos()) }
              }),
            })
            const textoPrimeira = removerCercaExterna(primeira.texto)
            // Run antiga, de antes da conferência no step: confere aqui, como antes.
            const a = (primeira as { conferencia?: ReturnType<typeof conferirResposta> }).conferencia ?? conferirResposta(textoPrimeira, await lerTextos())

            if (!a.erros.length) {
              revisado = montarRevisado(preparo, textoPrimeira, a)
            } else {
              await step.run(`revisar-ato${sufixo}:invalidar-1`, () => invalidarRecibo(primeira.chave))
              const pedidoReenviado = pedidoRevisorDeAtoComErro(pedido, a.erros)
              const identidadeReenvio = { ...identidade, efeito: `revisar-ato${sufixo}:reenvio` }
              const segunda = await passoPago({ step, stepId: `revisar-ato${sufixo}:reenvio`, sessaoId, fn: () =>
                comCancelamento(async (abortSignal) => {
                  const pago = await chamarTextoBruto(loggerInngest, identidadeReenvio, pedidoReenviado, { ...opcoes, abortSignal })
                  return { ...pago, conferencia: conferirResposta(removerCercaExterna(pago.texto), await lerTextos()) }
                }),
              })
              const textoSegunda = removerCercaExterna(segunda.texto)
              const b = (segunda as { conferencia?: ReturnType<typeof conferirResposta> }).conferencia ?? conferirResposta(textoSegunda, await lerTextos())
              if (!b.erros.length) {
                revisado = montarRevisado(preparo, textoSegunda, b)
              } else {
                await step.run(`revisar-ato${sufixo}:invalidar-2`, () => invalidarRecibo(segunda.chave))
                const motivo = aplicar
                  ? 'respondeu fora do formato ou com citações inválidas duas vezes'
                  : 'respondeu com citações que não estão nos capítulos duas vezes'
                throw new Error(
                  `O revisor de ato ${motivo} (ato ${ato}). Primeira: ${a.erros.slice(0, 5).join(' ')} Segunda: ${b.erros.slice(0, 5).join(' ')} As duas respostas pagas estão nos recibos, marcadas como inválidas; abra uma run nova.`,
                )
              }
            }
          }

          const proximo: PayloadRevisaoDeAto = {
            ...payload,
            fase: 'gravar',
            revisado,
          }
          await step.run(`salvar-revisado${sufixo}`, () => salvarCheckpoint(sessaoId, proximo, { inngestRunId: runId }))
          payload = proximo
          continue
        }

        if (payload.fase === 'gravar') {
          const revisado = payload.revisado
          if (!revisado) throw new Error(`Estado da revisão de ato incompleto para sessão ${sessaoId}: parecer ausente`)

          const gravado = await step.run(`gravar${sufixo}`, async () => {
            await exigirDonaAtiva(sessaoId, livro, 'revisao-de-ato', runId)
            await salvarCheckpoint(sessaoId, payload, { inngestRunId: runId })
            const alvo = ato === 'livro' ? 'livro inteiro' : `ato ${ato}${revisado.titulo ? ` (${revisado.titulo})` : ''}`
            const { arquivo, commit } = await gravarParecerDeAto(
              livro,
              ato,
              revisado.texto,
              `${alvo}, capítulos ${revisado.capitulos[0]} a ${revisado.capitulos[revisado.capitulos.length - 1]}`,
              { volta },
            )

            if (!aplicar) {
              const resultado: ResultadoRevisaoDeAto = {
                resultado: 'concluido',
                ato,
                capitulos: revisado.capitulos,
                arquivo,
                commit,
                trechosCitados: revisado.citados,
                trechosConferidos: revisado.conferidos,
                avisos: revisado.avisos,
              }
              const finalPayload: PayloadRevisaoDeAto = {
                ...payload,
                fase: 'concluido',
                resultado,
              }
              await marcarConcluido(sessaoId, 'concluido', finalPayload, runId)
              return { status: 'concluido' as const, resultado }
            }

            const { achados } = extrairAchadosDeAto(revisado.texto, { capitulosValidos: revisado.capitulos })
            const erros = achados.filter((a) => a.gravidade === 'erro')
            const comum = ato !== 'livro'
            // Ato comum: `risco` também vai à aplicação (repetição entre capítulos a VOZ trata como defeito, e o motor corrige o
            // que é objetivo sem perguntar). O portão do livro inteiro continua só com `erro`.
            const aplicaveis = comum ? achados.filter((a) => a.gravidade === 'erro' || a.gravidade === 'risco') : erros
            const riscosEGostos = resumirAchadosNaoAplicados(achados)
            const corrigidos = payload.corrigidos ?? []
            const pendencias = payload.pendencias ?? []
            const errosEncontradosTotal = (payload.errosEncontradosTotal ?? 0) + erros.length
            const errosAplicadosTotal = payload.errosAplicadosTotal ?? 0

            // Aprovado limpo só sem erro nesta leitura, sem pendência das voltas anteriores e sem dimensão underdeveloped: a
            // releitura que não acha erro não resolve a correção que o revisor não aplicou (achado 6 da auditoria contra o
            // Bun, 06/12/2026), e a dimensão subdesenvolvida é "carente de intervenção", que no Bun impede o "pass" e passa
            // pela deliberação (segunda auditoria, achado 2a). Sem deliberação aqui, ela espera o autor.
            const subdesenvolvidas = dimensoesSubdesenvolvidas(revisado.texto)
            // Em ato comum a dimensão subdesenvolvida não pede o autor: o ato conclui e a dimensão segue ao relatório final.
            if (erros.length === 0 && (pendencias.length > 0 || (!comum && subdesenvolvidas.length > 0))) {
              const espera: EsperaDeRevisaoDeAto = {
                ato,
                voltas: volta,
                aprovadoLimpo: false,
                arquivo,
                commit,
                errosRestantes: [],
                pendencias,
                riscosEGostos,
                ...(subdesenvolvidas.length ? { dimensoesSubdesenvolvidas: subdesenvolvidas } : {}),
              }
              const estadoEspera: PayloadRevisaoDeAto = {
                ...payload,
                fase: 'esperando_autor',
                arquivoParecer: arquivo,
                commitParecer: commit,
                riscosEGostos,
                espera,
              }
              await marcarEsperandoAutor(sessaoId, estadoEspera, inicial.ciclo, runId)
              return { status: 'espera' as const, espera }
            }

            if (aplicaveis.length === 0) {
              // O Claude terminou: nada mais a aplicar. A marca de ato revisado e a conclusão vêm depois do segundo leitor.
              const resultado: ResultadoRevisaoDeAto = {
                resultado: 'concluido',
                ato,
                capitulos: revisado.capitulos,
                arquivo,
                commit,
                trechosCitados: revisado.citados,
                trechosConferidos: revisado.conferidos,
                avisos: [...new Set([...revisado.avisos, ...payload.avisos])],
                aprovadoLimpo: true,
                voltas: volta,
                errosEncontrados: errosEncontradosTotal,
                errosAplicados: errosAplicadosTotal,
                capitulosCorrigidos: corrigidos,
                pendencias,
                riscosEGostos,
                ...(comum && subdesenvolvidas.length ? { dimensoesSubdesenvolvidas: subdesenvolvidas } : {}),
              }
              const aoSegundoLeitor: PayloadRevisaoDeAto = {
                ...payload,
                fase: 'segundo_leitor',
                arquivoParecer: arquivo,
                commitParecer: commit,
                riscosEGostos,
                resultadoClaude: resultado,
              }
              await salvarCheckpoint(sessaoId, aoSegundoLeitor, { inngestRunId: runId })
              return { status: 'segundo' as const, proximo: aoSegundoLeitor }
            }

            if (ato === 'livro' && volta > tetoVoltas) {
              const espera: EsperaDeRevisaoDeAto = {
                ato,
                voltas: tetoVoltas,
                aprovadoLimpo: false,
                arquivo,
                commit,
                errosRestantes: erros,
                pendencias,
                riscosEGostos,
                ...(subdesenvolvidas.length ? { dimensoesSubdesenvolvidas: subdesenvolvidas } : {}),
              }
              const estadoEspera: PayloadRevisaoDeAto = {
                ...payload,
                fase: 'esperando_autor',
                arquivoParecer: arquivo,
                commitParecer: commit,
                riscosEGostos,
                espera,
              }
              await marcarEsperandoAutor(sessaoId, estadoEspera, inicial.ciclo, runId)
              return { status: 'espera' as const, espera }
            }

            const proximo: PayloadRevisaoDeAto = {
              ...payload,
              fase: 'aplicar',
              volta,
              arquivoParecer: arquivo,
              commitParecer: commit,
              achadosMicro: achados,
              errosEncontradosTotal,
              riscosEGostos,
            }
            await salvarCheckpoint(sessaoId, proximo, { inngestRunId: runId })
            return { status: 'aplicar' as const, proximo }
          })

          if (gravado.status === 'concluido') {
            await notificarSeNecessario()
            return gravado.resultado
          }
          if (gravado.status === 'espera') {
            await notificarSeNecessario()
            return { sessaoId, livro, ato, estado: 'esperando_autor', espera: gravado.espera }
          }
          payload = gravado.proximo
          continue
        }

        if (payload.fase === 'segundo_leitor') {
          const doClaude = payload.resultadoClaude
          if (!doClaude) throw new Error(`Estado da revisão de ato incompleto para sessão ${sessaoId}: resultado do Claude ausente`)
          const segundo = await rodarSegundoLeitorDeAto({
            step,
            sessaoId,
            inngestRunId: runId,
            livro,
            ato,
            volta,
            ...(preparo.titulo ? { titulo: preparo.titulo } : {}),
            capitulos: preparo.capitulos,
            referencias: preparo.referencias,
            ...(preparo.idioma ? { idioma: preparo.idioma } : {}),
            ...(preparo.cartaAnterior ? { cartaAnterior: preparo.cartaAnterior } : {}),
          })
          const corrigidos = [...(doClaude.capitulosCorrigidos ?? []), ...segundo.capitulosCorrigidos]
          const riscosEGostos = [...(doClaude.riscosEGostos ?? []), ...segundo.naoAplicados]
          const avisos = [...new Set([...(doClaude.avisos ?? []), ...segundo.avisos])]
          const resultado: ResultadoRevisaoDeAto = {
            ...doClaude,
            avisos,
            capitulosCorrigidos: corrigidos,
            riscosEGostos,
            segundoLeitor: segundo.segundoLeitor,
          }
          const finalPayload: PayloadRevisaoDeAto = {
            ...payload,
            fase: 'concluido',
            avisos,
            corrigidos,
            riscosEGostos,
            resultado,
          }
          await step.run('concluir-ato', async () => {
            await marcarAtoRevisado(livro, ato, { voltas: doClaude.voltas ?? volta, parecer: doClaude.arquivo, capitulosCorrigidos: corrigidos.map((c) => c.capitulo) })
            await marcarConcluido(sessaoId, 'concluido', finalPayload, runId)
          })
          await notificarSeNecessario()
          return resultado
        }

        if (payload.fase === 'aplicar') {
          const achados = payload.achadosMicro ?? []
          const grupos = agruparAchadosPorCapitulo(achados, {
            // Ato comum aplica `erro` e `risco`; `gosto` fica só registrado. O portão do livro continua só com `erro`.
            gravidades: ato === 'livro' ? ['erro'] : ['erro', 'risco'],
            ordemCapitulos: preparo.capitulos.map((c) => c.id),
          })
          const errosDaVolta = achados.filter((a) => a.gravidade === 'erro')
          const aplicacao = await aplicarErrosDeAto({
            step,
            sessaoId,
            inngestRunId: runId,
            livro,
            ato,
            volta,
            grupos,
          })

          // Os avisos da aplicação (capítulo corrigido abaixo do mínimo, segunda auditoria, achado 3c) seguem no payload.
          const avisos = [...new Set([...payload.avisos, ...aplicacao.avisos])]
          payload = { ...payload, avisos }
          const corrigidos = [...(payload.corrigidos ?? []), ...aplicacao.capitulosCorrigidos]
          const pendencias = [...(payload.pendencias ?? []), ...aplicacao.pendencias]
          const errosAplicadosTotal = (payload.errosAplicadosTotal ?? 0) + aplicacao.errosAplicados
          const errosEncontradosTotal = payload.errosEncontradosTotal ?? errosDaVolta.length
          // Em ato comum, o que segue ao autor é o `gosto` e o `risco` que o revisor não aplicou; o aplicado sai da lista.
          const riscosEGostos =
            ato === 'livro'
              ? (payload.riscosEGostos ?? [])
              : [...(payload.riscosEGostos ?? []).filter((a) => a.gravidade === 'gosto'), ...aplicacao.riscosNaoAplicados]

          // O parecer desta volta é o que julgou as dimensões; a correção dos erros do Micro não as resolve (achado 2a).
          const subdesenvolvidas = payload.revisado ? dimensoesSubdesenvolvidas(payload.revisado.texto) : []
          const comDimensoes = subdesenvolvidas.length ? { dimensoesSubdesenvolvidas: subdesenvolvidas } : {}
          if (ato !== 'livro') {
            // Dimensão subdesenvolvida não bloqueia ato comum: só `erro` pendente espera o autor (decisão de 10/12/2026, beta real).
            if (pendencias.length === 0) {
              const resultado: ResultadoRevisaoDeAto = {
                resultado: 'concluido',
                ato,
                capitulos: preparo.capitulos.map((c) => c.id),
                arquivo: payload.arquivoParecer,
                commit: payload.commitParecer,
                trechosCitados: payload.revisado?.citados,
                trechosConferidos: payload.revisado?.conferidos,
                avisos: payload.avisos,
                aprovadoLimpo: true,
                voltas: volta,
                errosEncontrados: errosEncontradosTotal,
                errosAplicados: errosAplicadosTotal,
                capitulosCorrigidos: corrigidos,
                pendencias: [],
                riscosEGostos,
                riscosAplicados: aplicacao.riscosAplicados,
                ...comDimensoes,
              }
              // O Claude terminou de aplicar: o segundo leitor lê o ato já corrigido e só então o ato conclui.
              const aoSegundoLeitor: PayloadRevisaoDeAto = {
                ...payload,
                fase: 'segundo_leitor',
                riscosEGostos,
                corrigidos,
                pendencias: [],
                errosAplicadosTotal,
                resultadoClaude: resultado,
              }
              await step.run(`preparar-segundo-leitor${sufixo}`, () => salvarCheckpoint(sessaoId, aoSegundoLeitor, { inngestRunId: runId }))
              payload = aoSegundoLeitor
              continue
            }

            const espera: EsperaDeRevisaoDeAto = {
              ato,
              voltas: volta,
              aprovadoLimpo: false,
              arquivo: payload.arquivoParecer,
              commit: payload.commitParecer,
              errosRestantes: pendencias.length ? errosDaVolta : [],
              pendencias,
              riscosEGostos,
              ...comDimensoes,
            }
            const estadoEspera: PayloadRevisaoDeAto = {
              ...payload,
              fase: 'esperando_autor',
              corrigidos,
              pendencias,
              errosAplicadosTotal,
              espera,
            }
            await step.run(`esperar-aplicacao${sufixo}`, () => marcarEsperandoAutor(sessaoId, estadoEspera, inicial.ciclo, runId))
            await notificarSeNecessario()
            return { sessaoId, livro, ato, estado: 'esperando_autor', espera }
          }

          // Portão final do livro inteiro (`ato === 'livro'`): só relê se aplicou alguma correção; se nada mudou, pausa direto.
          if (aplicacao.capitulosCorrigidos.length === 0) {
            const espera: EsperaDeRevisaoDeAto = {
              ato,
              voltas: volta,
              aprovadoLimpo: false,
              arquivo: payload.arquivoParecer,
              commit: payload.commitParecer,
              errosRestantes: errosDaVolta,
              pendencias,
              riscosEGostos,
              ...comDimensoes,
            }
            const estadoEspera: PayloadRevisaoDeAto = {
              ...payload,
              fase: 'esperando_autor',
              corrigidos,
              pendencias,
              errosAplicadosTotal,
              espera,
            }
            await step.run(`esperar-portao${sufixo}`, () => marcarEsperandoAutor(sessaoId, estadoEspera, inicial.ciclo, runId))
            await notificarSeNecessario()
            return { sessaoId, livro, ato, estado: 'esperando_autor', espera }
          }

          const proximaVolta = volta + 1
          const proximo: PayloadRevisaoDeAto = {
            ...payload,
            fase: 'revisar',
            volta: proximaVolta,
            revisado: undefined,
            achadosMicro: undefined,
            corrigidos,
            pendencias,
            errosAplicadosTotal,
          }
          await step.run(`preparar-releitura-v${proximaVolta}`, () => salvarCheckpoint(sessaoId, proximo, { inngestRunId: runId }))
          payload = proximo
        }
      }

      throw new ExecucaoInterrompidaError(`Fase inesperada para revisão de ato ${sessaoId}: ${payload.fase}`)
    },
  )
}
