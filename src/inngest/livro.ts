// Orquestrador do livro inteiro no Inngest: usa `step.invoke` sobre capítulo e revisão de ato (REVISAO-INNGEST.md item 4),
// mantendo reserva/posse atômica em SQLite (`plot_runs`) e fallback de despacho por evento para testes unitários diretos.
import { TENTATIVAS_POR_STEP } from './repeticao'
import { z } from 'zod'
import { conferirLivro } from '../livro/conferencia'
import { FechamentoBloqueadoError, fecharLivro } from '../livro/fechamento'
import { capitulosDoAto, existe, lerLivro, marcaDeAtoRevisado, revisoesPendentes } from '../livro/livro'
import type { AchadoDeAto } from '../livro/parecer-de-ato'
import { eventoExecutarCapitulo, type ResultadoDoCapitulo } from './capitulo'
import { eventoAvancarLivro, eventoCancelarLivro } from './eventos-livro'
import {
  decidirRetomadaAutomatica,
  ESPERA_ENTRE_RETOMADAS,
  ESPERA_POR_RETOMADA_DE_FORA,
  MAX_ESPERAS_POR_RETOMADA_DE_FORA,
  type RetomadaAutomatica,
} from './retomada-automatica'
import { eventoExecutarRevisaoDeAto, type ResultadoRevisaoDeAto, TETO_VOLTAS_PORTAO_FINAL } from './revisao-de-ato'
import {
  ExecucaoInterrompidaError,
  exigirDonaAtiva,
  liberarReservaPorFalhaDeEnvio,
  marcarConcluido,
  marcarEsperandoAutor,
  marcarFalhou,
  marcarPausadoLivro,
  obterRunLocal,
  registrarEventoEnviado,
  reivindicarExecucaoLivro,
  RetomadaRecusadaError,
  reservarRetomada,
  reservarRun,
  salvarCheckpoint,
} from './runs'

export type FaseLivro = 'inicio' | 'executando' | 'revisao_final' | 'fechamento' | 'esperando_autor' | 'concluido'

export type EsperaDeLivro = {
  motivo: string
  mensagem: string
  subrunId?: string
  capitulo?: string
  ato?: string
  detalhe?: unknown
}

export type ResultadoDoLivro = {
  resultado: 'concluido' | 'bloqueado'
  livro: string
  capitulosAceitos: string[]
  atosRevisados: string[]
  riscosEGostos: AchadoDeAto[]
  avisos: string[]
  bloqueios?: string[]
  fechamento?: {
    arquivoLivroCompleto: string
    arquivoRelatorioFinal: string
    commit: string
    totalCapitulos: number
    totalPalavras: number
  }
}

export type PayloadLivro = {
  livro: string
  fase: FaseLivro
  avisos: string[]
  capitulosAceitos: string[]
  capitulosRestantes: string[]
  atosRevisados: string[]
  filaRevisoesAto: string[]
  riscosEGostos: AchadoDeAto[]
  pausaSolicitada?: boolean
  subrunAtivaId?: string
  subrunTipo?: 'capitulo' | 'revisao-de-ato'
  subrunAlvo?: string
  espera?: EsperaDeLivro
  resultado?: ResultadoDoLivro
  erro?: string
  /** Retomadas que a esteira fez sozinha depois de falha técnica ou de formato de uma sub-run (o operador lê aqui). */
  retomadasAutomaticas?: RetomadaAutomatica[]
}

type StepTools = {
  run: <T>(id: string, fn: () => Promise<T> | T) => Promise<T>
  sendEvent: (id: string, payload: { name: string; data: Record<string, unknown> }) => Promise<unknown>
  sleep?: (id: string, duracao: string) => Promise<unknown>
  invoke?: (id: string, opts: { function: unknown; data: Record<string, unknown>; timeout?: string | number }) => Promise<unknown>
}

export type FilhosLivro = {
  capitulo?: unknown
  revisaoDeAto?: unknown
}

function unirUnicos(base: string[], extras: string[]): string[] {
  const resultado = [...base]
  for (const item of extras) {
    if (!resultado.includes(item)) resultado.push(item)
  }
  return resultado
}

function unirAchados(base: AchadoDeAto[], novos: AchadoDeAto[]): AchadoDeAto[] {
  if (novos.length === 0) return base
  const assinaturas = new Set(base.map((a) => `${a.capitulo}|${a.gravidade}|${a.trecho}|${a.problema}`))
  const resultado = [...base]
  for (const achado of novos) {
    const chave = `${achado.capitulo}|${achado.gravidade}|${achado.trecho}|${achado.problema}`
    if (!assinaturas.has(chave)) {
      assinaturas.add(chave)
      resultado.push(achado)
    }
  }
  return resultado
}

function limparSubrun(payload: PayloadLivro): PayloadLivro {
  const { subrunAtivaId: _s, subrunTipo: _t, subrunAlvo: _a, espera: _e, ...resto } = payload
  return resto
}

async function montarEstadoInicial(livro: string, payloadBase: PayloadLivro): Promise<
  | { bloqueado: true; resultado: ResultadoDoLivro; avisos: string[] }
  | { bloqueado: false; payload: PayloadLivro }
> {
  const conf = await conferirLivro(livro)
  if (conf.bloqueios.length > 0) {
    return {
      bloqueado: true,
      avisos: conf.avisos,
      resultado: {
        resultado: 'bloqueado',
        livro,
        capitulosAceitos: conf.capitulosProntos,
        atosRevisados: [],
        riscosEGostos: [],
        avisos: conf.avisos,
        bloqueios: conf.bloqueios,
      },
    }
  }

  const definicao = await lerLivro(livro)
  const prontos = new Set(conf.capitulosProntos)
  const atosRevisados: string[] = []
  const filaRevisoesAto: string[] = []

  for (const ato of definicao.atos) {
    const recorte = await capitulosDoAto(livro, ato.id)
    const todosProntos = recorte.capitulos.length > 0 && recorte.capitulos.every((c) => prontos.has(c.id))
    if (!todosProntos) continue
    // Revisado é o ato com a marca de revisão concluída, não o que só tem parecer gravado (achado 6 da auditoria contra o Bun).
    const revisado = await existe(livro, marcaDeAtoRevisado(ato.id))
    if (revisado) atosRevisados.push(ato.id)
    else filaRevisoesAto.push(ato.id)
  }

  return {
    bloqueado: false,
    payload: {
      ...limparSubrun(payloadBase),
      fase: 'executando',
      avisos: unirUnicos(payloadBase.avisos, conf.avisos),
      capitulosAceitos: conf.capitulosProntos,
      capitulosRestantes: conf.capitulosPendentes,
      atosRevisados,
      filaRevisoesAto,
      riscosEGostos: payloadBase.riscosEGostos ?? [],
    },
  }
}

export function criarFuncaoLivro(inngest: { createFunction: (...args: any[]) => any }, filhos?: FilhosLivro) {
  return inngest.createFunction(
    {
      id: 'livro',
      // Tentativas só para o desligamento do motor no meio de um step; todo outro erro é definitivo (inngest/repeticao.ts).
      retries: TENTATIVAS_POR_STEP,
      checkpointing: true,
      concurrency: [{ scope: 'fn', key: 'event.data.livro', limit: 1 }],
      cancelOn: [
        {
          event: eventoCancelarLivro.name,
          if: 'async.data.sessaoId == event.data.sessaoId',
        },
      ],
      onFailure: async ({
        event,
        error,
      }: {
        event: { data: { run_id?: string; event?: { data?: { sessaoId?: string } } } }
        error: Error
      }) => {
        const sessaoId = event.data.event?.data?.sessaoId
        if (!sessaoId) return
        if (error.name === 'ExecucaoInterrompidaError') return
        await marcarFalhou(sessaoId, error.message, event.data.run_id)
      },
      triggers: [eventoAvancarLivro],
    },
    async ({
      event,
      step,
      runId,
    }: {
      event: { data: z.infer<typeof eventoAvancarLivro.schema> }
      step: StepTools
      runId: string
    }) => {
      const { sessaoId, livro } = event.data

      // 1. Reivindica execução do livro inteiro no SQLite (recusa se pausado/cancelado/concluido).
      const inicial = await step.run('iniciar-ou-retomar', () => reivindicarExecucaoLivro(sessaoId, runId))
      const payloadSalvo = (inicial.payload as Partial<PayloadLivro> | undefined) ?? {}
      let payload: PayloadLivro = {
        livro,
        fase: 'inicio',
        avisos: [],
        capitulosAceitos: [],
        capitulosRestantes: [],
        atosRevisados: [],
        filaRevisoesAto: [],
        riscosEGostos: [],
        ...payloadSalvo,
      }

      if (payload.fase === 'concluido') {
        await step.run('marcar-concluido', () => marcarConcluido(sessaoId, 'concluido', payload, runId))
        return payload.resultado
      }

      // 2. Conferência integral antes da primeira chamada paga (Fase 1 -> conferência do livro todo).
      if (payload.fase === 'inicio') {
        const preparo = await step.run('conferir-livro', async () => {
          const montado = await montarEstadoInicial(livro, payload)
          if (montado.bloqueado) {
            const finalPayload: PayloadLivro = {
              ...payload,
              fase: 'concluido',
              avisos: montado.avisos,
              resultado: montado.resultado,
            }
            await marcarConcluido(sessaoId, 'concluido', finalPayload, runId)
            return { bloqueado: true as const, resultado: montado.resultado }
          }
          await salvarCheckpoint(sessaoId, montado.payload, { inngestRunId: runId })
          return { bloqueado: false as const, payload: montado.payload }
        })

        if (preparo.bloqueado) return preparo.resultado
        payload = preparo.payload
      }

      // `retomarSozinho`: só onde a esteira pode invocar a sub-run de novo (o laço de step.invoke); na entrada, com sub-run
      // que já estava em voo, falha como antes e o autor retoma.
      const processarSubrun = async (
        stepId: string,
        subId: string,
        payloadAtual: PayloadLivro,
        erroInvocacao?: string,
        retomarSozinho = false,
      ) =>
        step.run(stepId, async () => {
          const atualLivro = await obterRunLocal(sessaoId)
          const pausaPendente = Boolean(atualLivro?.payload?.pausaSolicitada || payloadAtual.pausaSolicitada)
          const comPausa = <T extends PayloadLivro>(p: T): T => (pausaPendente ? { ...p, pausaSolicitada: true } : p)
          let sub = await obterRunLocal(subId)
          if (!sub) {
            const limpo = comPausa(limparSubrun(payloadAtual))
            await salvarCheckpoint(sessaoId, limpo, { inngestRunId: runId })
            return { acao: 'avancar' as const, payload: limpo }
          }

          if (erroInvocacao !== undefined && (sub.estado === 'reservada' || sub.estado === 'em_execucao')) {
            // Se `step.invoke` rejeitou antes do `onFailure` assíncrono do filho atualizar o SQLite, marca `falhou`
            // agora para não devolver `aguardar` sem ninguém notificar o livro depois.
            await marcarFalhou(sub.sessaoId, erroInvocacao, sub.inngestRunId)
            sub = (await obterRunLocal(subId)) ?? { ...sub, estado: 'falhou' }
          }

          if (sub.estado === 'reservada' || sub.estado === 'em_execucao') {
            return { acao: 'aguardar' as const, subSessaoId: sub.sessaoId }
          }

          if (sub.estado === 'esperando_autor') {
            const alvo = payloadAtual.subrunAlvo ?? sub.capitulo ?? ''
            const espera: EsperaDeLivro =
              sub.tipo === 'capitulo'
                ? {
                    motivo: 'capitulo_esperando_autor',
                    mensagem: `Capítulo ${alvo} aguarda decisão do autor (run ${sub.sessaoId}).`,
                    subrunId: sub.sessaoId,
                    capitulo: alvo,
                    detalhe: (sub.payload as { espera?: unknown } | undefined)?.espera,
                  }
                : {
                    motivo: alvo === 'livro' ? 'portao_final_esperando_autor' : 'revisao_ato_esperando_autor',
                    mensagem: `Revisão ${alvo} aguarda intervenção do autor (run ${sub.sessaoId}).`,
                    subrunId: sub.sessaoId,
                    ato: alvo,
                    detalhe: (sub.payload as { espera?: unknown } | undefined)?.espera,
                  }
            const estadoEspera: PayloadLivro = comPausa({
              ...payloadAtual,
              fase: 'esperando_autor',
              espera,
            })
            await marcarEsperandoAutor(sessaoId, estadoEspera, inicial.ciclo, runId)
            return { acao: 'retornar' as const, retorno: { sessaoId, livro, estado: 'esperando_autor', espera } }
          }

          if (sub.estado === 'falhou' || sub.estado === 'expirada' || sub.estado === 'cancelado') {
            const erroSub = String((sub.payload as { erro?: unknown } | undefined)?.erro ?? `estado "${sub.estado}"`)
            const decisao = retomarSozinho
              ? await decidirRetomadaAutomatica(sub, erroSub, payloadAtual.retomadasAutomaticas)
              : ({ retomar: false, motivo: 'fora do laço de invocação' } as const)
            if (decisao.retomar) {
              // A sub-run continua apontada no payload do livro: é ela que a esteira invoca de novo depois da espera.
              const comRetomada: PayloadLivro = comPausa({
                ...payloadAtual,
                retomadasAutomaticas: [
                  ...(payloadAtual.retomadasAutomaticas ?? []),
                  { subrun: sub.sessaoId, motivo: erroSub.slice(0, 500), quando: new Date().toISOString() },
                ],
              })
              await salvarCheckpoint(sessaoId, comRetomada, { inngestRunId: runId })
              return { acao: 'retomar' as const, subSessaoId: sub.sessaoId, payload: comRetomada }
            }
            const jaTentou = (payloadAtual.retomadasAutomaticas ?? []).filter((r) => r.subrun === sub.sessaoId).length
            const limpo: PayloadLivro = comPausa({
              ...limparSubrun(payloadAtual),
              fase: payloadAtual.fase === 'revisao_final' ? 'revisao_final' : 'executando',
            })
            await salvarCheckpoint(sessaoId, limpo, { inngestRunId: runId })
            const sufixo = jaTentou > 0 ? ` A esteira já tentou retomá-la ${jaTentou} ${jaTentou === 1 ? 'vez' : 'vezes'} sozinha.` : ''
            throw new Error(`Sub-run ${sub.tipo} (${sub.sessaoId}) terminou em "${sub.estado}": ${erroSub}${sufixo}`)
          }

          // Estado concluido ou descartado.
          if (sub.tipo === 'capitulo') {
            const capId = payloadAtual.subrunAlvo ?? sub.capitulo ?? ''
            const resCap = (sub.payload as { resultado?: ResultadoDoCapitulo } | undefined)?.resultado
            if (resCap?.decisao === 'bloqueado') {
              const espera: EsperaDeLivro = {
                motivo: 'capitulo_bloqueado',
                mensagem: `Capítulo ${capId} bloqueado na conferência: ${(resCap.bloqueios ?? []).join('; ')}`,
                subrunId: sub.sessaoId,
                capitulo: capId,
                detalhe: resCap,
              }
              const estadoEspera: PayloadLivro = comPausa({ ...limparSubrun(payloadAtual), fase: 'esperando_autor', espera })
              await marcarEsperandoAutor(sessaoId, estadoEspera, inicial.ciclo, runId)
              return { acao: 'retornar' as const, retorno: { sessaoId, livro, estado: 'esperando_autor', espera } }
            }

            if (sub.estado === 'descartado' || resCap?.decisao === 'descartar') {
              const pausaPorDescarte: PayloadLivro = comPausa({
                ...limparSubrun(payloadAtual),
                fase: 'executando',
                avisos: unirUnicos(payloadAtual.avisos, [`Capítulo ${capId} descartado pelo autor; esteira pausada.`]),
              })
              await marcarPausadoLivro(sessaoId, pausaPorDescarte, runId)
              return { acao: 'retornar' as const, retorno: { sessaoId, livro, estado: 'pausado', motivo: 'capitulo_descartado' } }
            }

            const pendentes =
              resCap?.revisaoPendente && resCap.revisaoPendente.length > 0
                ? resCap.revisaoPendente
                : capId
                  ? await revisoesPendentes(livro, capId)
                  : []
            const novosAtos = pendentes.filter(
              (a) => a !== 'livro' && !payloadAtual.atosRevisados.includes(a),
            )
            const proximo: PayloadLivro = comPausa({
              ...limparSubrun(payloadAtual),
              fase: 'executando',
              capitulosAceitos: capId ? unirUnicos(payloadAtual.capitulosAceitos, [capId]) : payloadAtual.capitulosAceitos,
              capitulosRestantes: payloadAtual.capitulosRestantes.filter((c) => c !== capId),
              filaRevisoesAto: unirUnicos(payloadAtual.filaRevisoesAto, novosAtos),
              avisos: unirUnicos(payloadAtual.avisos, resCap?.avisos ?? []),
            })
            await salvarCheckpoint(sessaoId, proximo, { inngestRunId: runId })
            return { acao: 'avancar' as const, payload: proximo }
          }

          // Sub-run revisao-de-ato concluída.
          const atoId = payloadAtual.subrunAlvo ?? String((sub.payload as { ato?: unknown } | undefined)?.ato ?? '')
          const resAto = (sub.payload as { resultado?: ResultadoRevisaoDeAto } | undefined)?.resultado
          const riscosAtualizados = unirAchados(payloadAtual.riscosEGostos, resAto?.riscosEGostos ?? [])

          if (resAto?.resultado === 'bloqueado') {
            const espera: EsperaDeLivro = {
              motivo: 'revisao_bloqueada',
              mensagem: `Revisão ${atoId} bloqueada: ${(resAto.bloqueios ?? []).join('; ')}`,
              subrunId: sub.sessaoId,
              ato: atoId,
              detalhe: resAto,
            }
            const estadoEspera: PayloadLivro = comPausa({
              ...limparSubrun(payloadAtual),
              fase: 'esperando_autor',
              riscosEGostos: riscosAtualizados,
              espera,
            })
            await marcarEsperandoAutor(sessaoId, estadoEspera, inicial.ciclo, runId)
            return { acao: 'retornar' as const, retorno: { sessaoId, livro, estado: 'esperando_autor', espera } }
          }

          if (atoId === 'livro') {
            if (
              resAto?.aprovadoLimpo &&
              payloadAtual.capitulosRestantes.length === 0 &&
              payloadAtual.filaRevisoesAto.length === 0
            ) {
              const paraFechar: PayloadLivro = comPausa({
                ...limparSubrun(payloadAtual),
                fase: 'fechamento',
                riscosEGostos: riscosAtualizados,
                avisos: unirUnicos(payloadAtual.avisos, resAto.avisos ?? []),
              })
              await salvarCheckpoint(sessaoId, paraFechar, { inngestRunId: runId })
              return { acao: 'avancar' as const, payload: paraFechar }
            }

            if (
              resAto?.aprovadoLimpo &&
              (payloadAtual.filaRevisoesAto.length > 0 || payloadAtual.capitulosRestantes.length > 0)
            ) {
              const retomandoAtos: PayloadLivro = comPausa({
                ...limparSubrun(payloadAtual),
                fase: 'executando',
                riscosEGostos: riscosAtualizados,
                avisos: unirUnicos(payloadAtual.avisos, resAto.avisos ?? []),
              })
              await salvarCheckpoint(sessaoId, retomandoAtos, { inngestRunId: runId })
              return { acao: 'avancar' as const, payload: retomandoAtos }
            }

            const espera: EsperaDeLivro = {
              motivo: 'portao_final_com_pendencias',
              mensagem: 'Revisão final do livro não aprovou limpo e exige intervenção do autor.',
              subrunId: sub.sessaoId,
              ato: 'livro',
              detalhe: resAto,
            }
            const estadoEspera: PayloadLivro = comPausa({
              ...limparSubrun(payloadAtual),
              fase: 'esperando_autor',
              riscosEGostos: riscosAtualizados,
              espera,
            })
            await marcarEsperandoAutor(sessaoId, estadoEspera, inicial.ciclo, runId)
            return { acao: 'retornar' as const, retorno: { sessaoId, livro, estado: 'esperando_autor', espera } }
          }

          const proximo: PayloadLivro = comPausa({
            ...limparSubrun(payloadAtual),
            fase: 'executando',
            atosRevisados: atoId ? unirUnicos(payloadAtual.atosRevisados, [atoId]) : payloadAtual.atosRevisados,
            filaRevisoesAto: payloadAtual.filaRevisoesAto.filter((a) => a !== atoId),
            riscosEGostos: riscosAtualizados,
            avisos: unirUnicos(payloadAtual.avisos, resAto?.avisos ?? []),
          })
          await salvarCheckpoint(sessaoId, proximo, { inngestRunId: runId })
          return { acao: 'avancar' as const, payload: proximo }
        })

      // 3. Se havia sub-run em voo ao entrar (retomada após queda/pausa legada), processa seu desfecho antes do loop.
      if (payload.subrunAtivaId) {
        const desfecho = await processarSubrun('processar-subrun', payload.subrunAtivaId, payload)
        if (desfecho.acao === 'aguardar') {
          return { sessaoId, livro, aguardandoSubrun: desfecho.subSessaoId }
        }
        if (desfecho.acao === 'retornar') {
          return desfecho.retorno
        }
        payload = desfecho.payload
      }

      const usaInvoke = Boolean(filhos && step.invoke)

      for (let iteracao = 0; ; iteracao++) {
        if (payload.fase === 'fechamento') {
          return await step.run('fechar-livro', async () => {
            await exigirDonaAtiva(sessaoId, livro, 'livro', runId)
            try {
              const fechamento = await fecharLivro(livro, {
                riscosEGostos: payload.riscosEGostos,
                avisos: payload.avisos,
              })
              const resultadoFinal: ResultadoDoLivro = {
                resultado: 'concluido',
                livro,
                capitulosAceitos: payload.capitulosAceitos,
                atosRevisados: payload.atosRevisados,
                        riscosEGostos: payload.riscosEGostos,
                avisos: payload.avisos,
                fechamento: {
                  arquivoLivroCompleto: fechamento.arquivoLivroCompleto,
                  arquivoRelatorioFinal: fechamento.arquivoRelatorioFinal,
                  commit: fechamento.commit,
                  totalCapitulos: fechamento.totalCapitulos,
                  totalPalavras: fechamento.totalPalavras,
                },
              }
              const finalPayload: PayloadLivro = {
                ...limparSubrun(payload),
                fase: 'concluido',
                resultado: resultadoFinal,
              }
              await marcarConcluido(sessaoId, 'concluido', finalPayload, runId)
              return resultadoFinal
            } catch (erro) {
              if (erro instanceof FechamentoBloqueadoError) {
                const espera: EsperaDeLivro = {
                  motivo: 'fechamento_bloqueado',
                  mensagem: erro.message,
                  detalhe: { bloqueios: erro.bloqueios },
                }
                const estadoEspera: PayloadLivro = {
                  ...limparSubrun(payload),
                  fase: 'fechamento',
                  espera,
                }
                await marcarEsperandoAutor(sessaoId, estadoEspera, inicial.ciclo, runId)
                return { sessaoId, livro, estado: 'esperando_autor', espera }
              }
              throw erro
            }
          })
        }

        // 4. Decide o próximo passo (ou pausa em ponto seguro se solicitado pelo autor).
        const sufixoDecisao = iteracao === 0 ? '' : `-${iteracao}`
        const acao = await step.run(`decidir-e-reservar-proximo${sufixoDecisao}`, async () => {
          await exigirDonaAtiva(sessaoId, livro, 'livro', runId)
          const atualBanco = await obterRunLocal(sessaoId)
          const payloadFresco = (atualBanco?.payload as Partial<PayloadLivro> | undefined) ?? {}
          if (payloadFresco.pausaSolicitada || payload.pausaSolicitada) {
            const { pausaSolicitada: _p, ...semPausa } = { ...payload, ...payloadFresco }
            await marcarPausadoLivro(sessaoId, semPausa as PayloadLivro, runId)
            return { tipo: 'pausado' as const }
          }

          let estadoAtual: PayloadLivro = { ...payload, fase: 'executando' }

          // Prioridade 1: revisões de ato na fila.
          if (estadoAtual.filaRevisoesAto.length > 0) {
            const atoAlvo = estadoAtual.filaRevisoesAto[0]!
            const reserva = await reservarRun({
              tipo: 'revisao-de-ato',
              livro,
              livroSessaoId: sessaoId,
              payload: {
                livro,
                ato: atoAlvo,
                fase: 'inicio',
                aplicar: true,
                tetoVoltas: 1,
                livroSessaoId: sessaoId,
                volta: 1,
                avisos: [],
              },
            })
            const comSub: PayloadLivro = {
              ...estadoAtual,
              subrunAtivaId: reserva.sessaoId,
              subrunTipo: 'revisao-de-ato',
              subrunAlvo: atoAlvo,
            }
            await salvarCheckpoint(sessaoId, comSub, { inngestRunId: runId })
            return { tipo: 'revisao-de-ato' as const, subSessaoId: reserva.sessaoId, ato: atoAlvo, tetoVoltas: 1, payload: comSub }
          }

          // Prioridade 2: próximo capítulo pendente (pula se já houver manuscrito no disco, no outputPath do livro.json).
          const saidaDe = new Map((await lerLivro(livro)).capitulos.map((c) => [c.id, c.outputPath]))
          while (estadoAtual.capitulosRestantes.length > 0) {
            const capAlvo = estadoAtual.capitulosRestantes[0]!
            const saida = saidaDe.get(capAlvo)
            const jaExiste = saida !== undefined && (await existe(livro, saida))
            if (jaExiste) {
              const pendentes = (await revisoesPendentes(livro, capAlvo)).filter(
                (a) => a !== 'livro' && !estadoAtual.atosRevisados.includes(a),
              )
              estadoAtual = {
                ...estadoAtual,
                capitulosAceitos: unirUnicos(estadoAtual.capitulosAceitos, [capAlvo]),
                capitulosRestantes: estadoAtual.capitulosRestantes.slice(1),
                filaRevisoesAto: unirUnicos(estadoAtual.filaRevisoesAto, pendentes),
              }
              await salvarCheckpoint(sessaoId, estadoAtual, { inngestRunId: runId })
              if (estadoAtual.filaRevisoesAto.length > 0) {
                const atoAlvo = estadoAtual.filaRevisoesAto[0]!
                const reserva = await reservarRun({
                  tipo: 'revisao-de-ato',
                  livro,
                  livroSessaoId: sessaoId,
                  payload: {
                    livro,
                    ato: atoAlvo,
                    fase: 'inicio',
                    aplicar: true,
                    tetoVoltas: 1,
                    livroSessaoId: sessaoId,
                    volta: 1,
                    avisos: [],
                  },
                })
                const comSub: PayloadLivro = {
                  ...estadoAtual,
                  subrunAtivaId: reserva.sessaoId,
                  subrunTipo: 'revisao-de-ato',
                  subrunAlvo: atoAlvo,
                }
                await salvarCheckpoint(sessaoId, comSub, { inngestRunId: runId })
                return { tipo: 'revisao-de-ato' as const, subSessaoId: reserva.sessaoId, ato: atoAlvo, tetoVoltas: 1, payload: comSub }
              }
              continue
            }

            const reserva = await reservarRun({
              tipo: 'capitulo',
              livro,
              capitulo: capAlvo,
              livroSessaoId: sessaoId,
              payload: {
                livro,
                capitulo: capAlvo,
                fase: 'inicio',
                modo: 'autonomo',
                livroSessaoId: sessaoId,
                reescritas: 0,
                avisos: [],
              },
            })
            const comSub: PayloadLivro = {
              ...estadoAtual,
              subrunAtivaId: reserva.sessaoId,
              subrunTipo: 'capitulo',
              subrunAlvo: capAlvo,
            }
            await salvarCheckpoint(sessaoId, comSub, { inngestRunId: runId })
            return { tipo: 'capitulo' as const, subSessaoId: reserva.sessaoId, capitulo: capAlvo, payload: comSub }
          }

          // Todos os capítulos escritos e as revisões de ato feitas: o portão final do livro inteiro.
          // Portão final do livro inteiro (`ato: 'livro'`, aplicar: true, tetoVoltas: 2).
          const reservaFinal = await reservarRun({
            tipo: 'revisao-de-ato',
            livro,
            livroSessaoId: sessaoId,
            payload: {
              livro,
              ato: 'livro',
              fase: 'inicio',
              aplicar: true,
              tetoVoltas: TETO_VOLTAS_PORTAO_FINAL,
              livroSessaoId: sessaoId,
              volta: 1,
              avisos: [],
            },
          })
          const comFinal: PayloadLivro = {
            ...estadoAtual,
            fase: 'revisao_final',
            subrunAtivaId: reservaFinal.sessaoId,
            subrunTipo: 'revisao-de-ato',
            subrunAlvo: 'livro',
          }
          await salvarCheckpoint(sessaoId, comFinal, { inngestRunId: runId })
          return {
            tipo: 'revisao-de-ato' as const,
            subSessaoId: reservaFinal.sessaoId,
            ato: 'livro',
            tetoVoltas: TETO_VOLTAS_PORTAO_FINAL,
            payload: comFinal,
          }
        })

        if (acao.tipo === 'pausado') {
          return { sessaoId, livro, estado: 'pausado' }
        }
        payload = acao.payload

        if (!usaInvoke) {
          // Caminho legado via evento (para testes unitários sem `step.invoke` nem funções filhas).
          if (acao.tipo === 'capitulo') {
            try {
              const enviado = (await step.sendEvent(`disparar-capitulo-${acao.capitulo}`, {
                name: eventoExecutarCapitulo.name,
                data: {
                  sessaoId: acao.subSessaoId,
                  livro,
                  capitulo: acao.capitulo,
                  modo: 'autonomo',
                  livroSessaoId: sessaoId,
                  chaveSingleton: `${livro}:${acao.subSessaoId}`,
                },
              })) as { ids?: string[] } | undefined
              const eventId = enviado?.ids?.[0]
              if (eventId) {
                await step.run(`registrar-evento-subrun-${acao.subSessaoId}`, () =>
                  registrarEventoEnviado(acao.subSessaoId, eventId),
                )
              }
            } catch (erro) {
              await liberarReservaPorFalhaDeEnvio(acao.subSessaoId, erro instanceof Error ? erro.message : String(erro))
              throw erro
            }
            return { sessaoId, livro, despachado: 'capitulo', capitulo: acao.capitulo, subrunId: acao.subSessaoId }
          }

          try {
            const enviado = (await step.sendEvent(`disparar-revisao-${acao.ato}`, {
              name: eventoExecutarRevisaoDeAto.name,
              data: {
                sessaoId: acao.subSessaoId,
                livro,
                ato: acao.ato,
                aplicar: true,
                tetoVoltas: acao.tetoVoltas,
                livroSessaoId: sessaoId,
                chaveSingleton: `revisao-de-ato:${livro}:${acao.subSessaoId}`,
              },
            })) as { ids?: string[] } | undefined
            const eventId = enviado?.ids?.[0]
            if (eventId) {
              await step.run(`registrar-evento-subrun-${acao.subSessaoId}`, () =>
                registrarEventoEnviado(acao.subSessaoId, eventId),
              )
            }
          } catch (erro) {
            await liberarReservaPorFalhaDeEnvio(acao.subSessaoId, erro instanceof Error ? erro.message : String(erro))
            throw erro
          }
          return { sessaoId, livro, despachado: 'revisao-de-ato', ato: acao.ato, subrunId: acao.subSessaoId }
        }

        // Execução nativa com `step.invoke`: o pai aguarda sem ocupar vaga nem usar evento de volta.
        // Se a sub-run falha por motivo técnico ou de formato, o laço espera, a retoma (reservarRetomada, o mesmo portão e a
        // mesma reserva de POST /plot/runs/<id>/retomar) e a invoca de novo: `retomada` conta as feitas nesta sub-run e entra
        // nos ids dos steps, que precisam ser novos para o Inngest não devolver o resultado antigo.
        let retomada = 0
        // `semInvocar`: a sub-run foi retomada por fora (POST /plot/runs/<id>/retomar) durante a espera da retomada
        // automática; a esteira não a invoca de novo, só lê o desfecho dela.
        let semInvocar = false
        for (;;) {
          const sufixo = retomada === 0 ? '' : `-r${retomada}`
          const dadosDeRetomada = retomada === 0 ? {} : { origem: 'retomar' as const }
          let erroInvocacao: string | undefined
          if (semInvocar) {
            // nada a invocar: segue para processarSubrun
          } else if (acao.tipo === 'capitulo') {
            let parte = 0
            for (;;) {
              let retornoInvoke: unknown
              try {
                retornoInvoke = await step.invoke!(`invocar-capitulo-${acao.capitulo}-${acao.subSessaoId}-p${parte}${sufixo}`, {
                  function: filhos!.capitulo,
                  data: {
                    sessaoId: acao.subSessaoId,
                    livro,
                    capitulo: acao.capitulo,
                    modo: 'autonomo',
                    livroSessaoId: sessaoId,
                    invocadoPorLivro: true,
                    parte,
                    chaveSingleton: `${livro}:${acao.subSessaoId}:p${parte}${sufixo}`,
                    ...dadosDeRetomada,
                  },
                  timeout: '12h',
                })
              } catch (erro) {
                erroInvocacao = erro instanceof Error ? erro.message : String(erro)
                break
              }
              const ret = retornoInvoke as { continuacao?: boolean; parte?: number } | undefined
              if (ret?.continuacao && typeof ret.parte === 'number') {
                parte = ret.parte
                continue
              }
              break
            }
          } else {
            try {
              await step.invoke!(`invocar-revisao-${acao.ato}-${acao.subSessaoId}${sufixo}`, {
                function: filhos!.revisaoDeAto,
                data: {
                  sessaoId: acao.subSessaoId,
                  livro,
                  ato: acao.ato,
                  aplicar: true,
                  tetoVoltas: acao.tetoVoltas,
                  livroSessaoId: sessaoId,
                  invocadoPorLivro: true,
                  chaveSingleton: `revisao-de-ato:${livro}:${acao.subSessaoId}${sufixo}`,
                  ...dadosDeRetomada,
                },
                timeout: '12h',
              })
            } catch (erro) {
              erroInvocacao = erro instanceof Error ? erro.message : String(erro)
              // Falha/cancelamento/adiamento do filho é lido do SQLite por `processarSubrun`.
            }
          }

          const desfecho = await processarSubrun(
            `processar-subrun-${acao.subSessaoId}${sufixo}${semInvocar ? '-de-fora' : ''}`,
            acao.subSessaoId,
            payload,
            erroInvocacao,
            true,
          )
          semInvocar = false
          if (desfecho.acao === 'retomar') {
            retomada++
            payload = desfecho.payload
            await step.sleep?.(`espera-retomada-${acao.subSessaoId}-${retomada}`, ESPERA_ENTRE_RETOMADAS)
            // A reserva pode ser recusada porque alguém retomou a sub-run à mão durante a espera. Em execução, a esteira
            // espera o fim dela; já terminada (concluída, esperando o autor, falhou de novo), lê o desfecho sem invocar.
            let esperas = 0
            let reservou = false
            for (;;) {
              const tentativa = await step.run(
                `retomar-subrun-${acao.subSessaoId}-${retomada}${esperas === 0 ? '' : `-e${esperas}`}`,
                async () => {
                  try {
                    await reservarRetomada(desfecho.subSessaoId)
                    return { reservou: true as const }
                  } catch (erro) {
                    if (!(erro instanceof RetomadaRecusadaError)) throw erro
                    const sub = await obterRunLocal(desfecho.subSessaoId)
                    return { reservou: false as const, estado: sub?.estado ?? 'ausente' }
                  }
                },
              )
              if (tentativa.reservou) {
                reservou = true
                break
              }
              if (tentativa.estado !== 'reservada' && tentativa.estado !== 'em_execucao') break
              esperas++
              if (esperas > MAX_ESPERAS_POR_RETOMADA_DE_FORA) {
                throw new Error(
                  `Sub-run ${desfecho.subSessaoId} retomada por fora segue em "${tentativa.estado}" depois de ${MAX_ESPERAS_POR_RETOMADA_DE_FORA} esperas de ${ESPERA_POR_RETOMADA_DE_FORA}.`,
                )
              }
              await step.sleep?.(`espera-retomada-de-fora-${acao.subSessaoId}-${retomada}-${esperas}`, ESPERA_POR_RETOMADA_DE_FORA)
            }
            if (!reservou) semInvocar = true
            continue
          }
          if (desfecho.acao === 'aguardar') {
            return { sessaoId, livro, aguardandoSubrun: desfecho.subSessaoId }
          }
          if (desfecho.acao === 'retornar') {
            return desfecho.retorno
          }
          payload = desfecho.payload
          break
        }
      }
    },
  )
}
