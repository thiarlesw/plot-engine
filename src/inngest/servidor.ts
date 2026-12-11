// Servidor HTTP próprio (Hono + @hono/node-server) em 127.0.0.1:4112 com as rotas /plot/*. As funções chegam ao Inngest
// pelo `connect` (inngest/conexao.ts), não por uma rota HTTP de entrada.
import { createAdaptorServer, type ServerType } from '@hono/node-server'
import { Hono } from 'hono'
import type { Server } from 'node:http'
import { z } from 'zod'
import { inicializarBanco } from '../banco'
import { consumoDoLivro } from '../consumo'
import { lerCopiaAutoral } from '../livro/livro'
import { limpar, marcas } from '../models/indisponibilidade'
import { criarProtecaoDeOrigem } from '../rotas/protecao-de-origem'
import { prepararTabelaRuns } from './ciclo-estado'
import { INNGEST_APP_ID, INNGEST_SIGNING_KEY, PORTA_APP, URL_INNGEST } from './cliente'
import { estadoDaConexaoInngest } from './conexao'
import { EVENTO_COTA_LIBERADA } from './espera-de-cota'
import { EVENTOS, inngest } from './funcoes'
import { validarPastaDeDadosDeProva } from './guarda-dados'
import type { PayloadLivro } from './livro'
import {
  CancelamentoRecusadoError,
  cancelarRunLocal,
  ConflitoDeLivroError,
  DecisaoRecusadaError,
  liberarReservaPorFalhaDeEnvio,
  limparReservasExpiradas,
  listarRunsLocais,
  obterRunLivroAtiva,
  obterRunLivroRecente,
  obterRunLocal,
  reconciliarReservasComInngest,
  reconciliarRunOrfa,
  registrarDecisaoDoAutor,
  registrarEventoEnviado,
  reservarRetomada,
  reservarRun,
  RetomadaRecusadaError,
  reverterDecisaoPorFalhaDeEnvio,
  reverterRetomadaPorFalhaDeEnvio,
  RunNaoEncontradaError,
  solicitarPausaLivro,
  type RunRegistrada,
} from './runs'

validarPastaDeDadosDeProva()

export const REQUEST_TIMEOUT_MS = 50 * 60_000
export const HEADERS_TIMEOUT_MS = 65_000

const CLIS = ['claude', 'agy']
const identificador = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]*$/)

const iniciarCapituloSchema = z
  .object(
    {
      livro: identificador.describe('Id do livro'),
      capitulo: identificador.describe('Id do capítulo'),
      modo: z.enum(['supervisionado', 'autonomo']).optional(),
      soEscrita: z.boolean().optional(),
      esforcoEscritor: z.enum(['medium', 'high']).optional(),
      formaEscritor: z.enum(['agente', 'unica']).optional(),
    },
    { error: 'Informe livro e capitulo num objeto JSON, por exemplo {"livro":"meu-livro","capitulo":"P01"}.' },
  )
  .refine((d) => !d.esforcoEscritor || d.soEscrita, {
    message: 'esforcoEscritor só é aceito com soEscrita: true.',
  })

const iniciarRevisaoDeAtoSchema = z.object(
  {
    livro: identificador.describe('Id do livro'),
    ato: identificador.describe('Id de um ato do livro.json, ou "livro" para o livro inteiro'),
    aplicar: z.boolean().optional(),
    tetoVoltas: z.number().int().min(1).max(5).optional(),
  },
  { error: 'Informe livro e ato num objeto JSON, por exemplo {"livro":"meu-livro","ato":"ato1"}.' },
)

const iniciarLivroSchema = z.object(
  {
    livro: identificador.describe('Id do livro'),
  },
  { error: 'Informe livro num objeto JSON, por exemplo {"livro":"meu-livro"}.' },
)

const decidirEntradaSchema = z.object(
  {
    livro: z.string({ error: 'Informe o livro no campo "livro" (texto: o nome da pasta do livro).' }).min(1, 'Informe o livro no campo "livro" (texto: o nome da pasta do livro).'),
    decisao: z.unknown().optional(),
    nota: z.unknown().optional(),
    arquivo: z.unknown().optional(),
  },
  { error: 'Informe o livro e a decisão num objeto JSON, por exemplo {"livro":"meu-livro","decisao":"aceitar"}.' },
)

function extrairIdEvento(resultado: unknown): string | undefined {
  if (!resultado || typeof resultado !== 'object') return undefined
  const ids = (resultado as { ids?: unknown }).ids
  if (Array.isArray(ids) && typeof ids[0] === 'string') return ids[0]
  return undefined
}

function resumirRun(run: RunRegistrada, completo = false) {
  const payload = run.payload ?? {}
  return {
    id: run.sessaoId,
    runId: run.sessaoId,
    sessaoId: run.sessaoId,
    tipo: run.tipo,
    livro: run.livro,
    ...(run.capitulo ? { capitulo: run.capitulo } : {}),
    ...(typeof payload.ato === 'string' ? { ato: payload.ato } : {}),
    estado: run.estado,
    ciclo: run.ciclo,
    ...(run.inngestRunId ? { inngestRunId: run.inngestRunId } : {}),
    ...(run.inngestEventId ? { inngestEventId: run.inngestEventId } : {}),
    ...(payload.fase ? { fase: payload.fase } : {}),
    ...(payload.espera ? { espera: payload.espera } : {}),
    ...(payload.resultado ? { resultado: payload.resultado } : {}),
    ...(payload.erro ? { erro: payload.erro } : {}),
    ...(Array.isArray(payload.retomadasAutomaticas) && payload.retomadasAutomaticas.length > 0 ? { retomadasAutomaticas: payload.retomadasAutomaticas } : {}),
    ...(run.aguardandoCota ? { aguardandoCota: run.aguardandoCota } : {}),
    ...(completo && Array.isArray(payload.avisos) ? { avisos: payload.avisos } : {}),
    criadoEm: run.criadoEm,
    atualizadoEm: run.atualizadoEm,
  }
}

async function cancelarNaApiInngest(inngestRunId: string): Promise<void> {
  try {
    const resposta = await fetch(`${URL_INNGEST}/v2/runs/${encodeURIComponent(inngestRunId)}/cancel`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        ...(INNGEST_SIGNING_KEY ? { authorization: `Bearer ${INNGEST_SIGNING_KEY}` } : {}),
      },
      body: '{}',
    })
    if (!resposta.ok) {
      const corpo = await resposta.text().catch(() => '')
      console.warn(`Falha ao cancelar run ${inngestRunId} na API do Inngest (HTTP ${resposta.status}): ${corpo}`)
    }
  } catch (erro) {
    console.warn(`Erro ao cancelar run ${inngestRunId} na API do Inngest: ${erro instanceof Error ? erro.message : String(erro)}`)
  }
}

function reservaVencidaComEvento(run?: RunRegistrada): boolean {
  return Boolean(
    run &&
      run.estado === 'reservada' &&
      run.inngestEventId &&
      run.reservadoAte &&
      run.reservadoAte <= new Date().toISOString(),
  )
}

async function reservarComReconciliacao(args: Parameters<typeof reservarRun>[0]): Promise<RunRegistrada> {
  try {
    return await reservarRun(args)
  } catch (erro) {
    if (erro instanceof ConflitoDeLivroError && reservaVencidaComEvento(erro.ativa)) {
      const expiradas = await reconciliarReservasComInngest()
      if (expiradas > 0) return await reservarRun(args)
    }
    throw erro
  }
}

const ESTADOS_DE_SUBRUN_PARADA: readonly RunRegistrada['estado'][] = ['falhou', 'cancelado', 'expirada']

/**
 * Estado local `em_execucao` com a run do Inngest morta (queda no meio de um step): confere o estado real no Inngest
 * antes de recusar a retomada (runs.ts, reconciliarRunOrfa). Para o livro, quem morre é a sub-run em voo: o livro
 * fica `em_execucao` esperando o `avancar` que ela não mandou. Nesse caso a retomada do livro retoma a sub-run, com o
 * mesmo sessaoId (os recibos pagos valem) e o `livroSessaoId` no payload, que avisa o livro quando ela terminar.
 * Devolve o id a retomar.
 */
async function reconciliarAntesDeRetomar(sessaoId: string): Promise<string> {
  const run = await obterRunLocal(sessaoId)
  if (!run || run.estado !== 'em_execucao') return sessaoId
  const opcoes = { cancelar: cancelarNaApiInngest }
  if (run.tipo !== 'livro') {
    await reconciliarRunOrfa(sessaoId, opcoes)
    return sessaoId
  }
  const subId = typeof run.payload?.subrunAtivaId === 'string' ? run.payload.subrunAtivaId : undefined
  const sub = subId ? await obterRunLocal(subId) : undefined
  if (sub) {
    if (sub.estado === 'em_execucao') await reconciliarRunOrfa(sub.sessaoId, opcoes)
    const depois = await obterRunLocal(sub.sessaoId)
    if (depois && ESTADOS_DE_SUBRUN_PARADA.includes(depois.estado)) return depois.sessaoId
    return sessaoId
  }
  await reconciliarRunOrfa(sessaoId, opcoes)
  return sessaoId
}

async function retomarComReconciliacao(pedido: string): Promise<{ run: RunRegistrada; estadoAnterior?: RunRegistrada['estado'] }> {
  const sessaoId = await reconciliarAntesDeRetomar(pedido)
  let anterior = await obterRunLocal(sessaoId)
  if (reservaVencidaComEvento(anterior)) {
    const expiradas = await reconciliarReservasComInngest()
    if (expiradas > 0) anterior = await obterRunLocal(sessaoId)
  }
  try {
    return { run: await reservarRetomada(sessaoId), estadoAnterior: anterior?.estado }
  } catch (erro) {
    if (erro instanceof ConflitoDeLivroError && reservaVencidaComEvento(erro.ativa)) {
      const expiradas = await reconciliarReservasComInngest()
      if (expiradas > 0) {
        return { run: await reservarRetomada(sessaoId), estadoAnterior: anterior?.estado }
      }
    }
    throw erro
  }
}

export function criarAppHono() {
  const app = new Hono()

  // Proteção de origem (Host, Origin, Content-Type) em todas as rotas /plot/*.
  app.use('/plot/*', criarProtecaoDeOrigem(`127.0.0.1:${PORTA_APP}`))

  app.get('/plot/saude', async (c) => {
    await inicializarBanco()
    await prepararTabelaRuns()
    return c.json({ ok: true, app: INNGEST_APP_ID, pid: process.pid, porta: PORTA_APP, inngest: URL_INNGEST, conexaoInngest: estadoDaConexaoInngest() })
  })

  app.post('/plot/capitulos', async (c) => {
    let corpo: unknown
    try {
      corpo = await c.req.json()
    } catch {
      return c.json({ aceita: false, mensagem: 'O corpo precisa ser um JSON válido, por exemplo {"livro":"meu-livro","capitulo":"P01"}.' }, 400)
    }
    const entrada = iniciarCapituloSchema.safeParse(corpo)
    if (!entrada.success) {
      return c.json({ aceita: false, mensagem: entrada.error.issues[0]?.message ?? 'Entrada inválida para iniciar capítulo.' }, 400)
    }
    const { livro, capitulo, modo, soEscrita, esforcoEscritor, formaEscritor } = entrada.data
    let reserva: RunRegistrada
    try {
      reserva = await reservarComReconciliacao({
        tipo: 'capitulo',
        livro,
        capitulo,
        payload: {
          livro,
          capitulo,
          ...(modo ? { modo } : {}),
          ...(soEscrita ? { soEscrita: true } : {}),
          ...(esforcoEscritor ? { esforcoEscritor } : {}),
          ...(formaEscritor ? { formaEscritor } : {}),
          fase: 'inicio',
          avisos: [],
        },
      })
    } catch (erro) {
      if (erro instanceof ConflitoDeLivroError) {
        return c.json({ aceita: false, mensagem: erro.message, runAtiva: erro.ativa ? resumirRun(erro.ativa) : undefined }, 409)
      }
      throw erro
    }

    try {
      const enviado = await inngest.send({
        name: EVENTOS.executarCapitulo,
        data: {
          sessaoId: reserva.sessaoId,
          livro,
          capitulo,
          ...(modo ? { modo } : {}),
          ...(soEscrita ? { soEscrita: true } : {}),
          ...(esforcoEscritor ? { esforcoEscritor } : {}),
          ...(formaEscritor ? { formaEscritor } : {}),
          origem: 'inicio',
          parte: 0,
          chaveSingleton: `${livro}:${reserva.sessaoId}`,
        },
      })
      const eventId = extrairIdEvento(enviado)
      if (eventId) await registrarEventoEnviado(reserva.sessaoId, eventId)
    } catch (erro) {
      await liberarReservaPorFalhaDeEnvio(reserva.sessaoId, `Falha ao enviar evento ao Inngest: ${erro instanceof Error ? erro.message : String(erro)}`)
      return c.json({ aceita: false, mensagem: 'Não foi possível iniciar o capítulo no servidor Inngest.' }, 502)
    }

    return c.json(
      {
        aceita: true,
        runId: reserva.sessaoId,
        sessaoId: reserva.sessaoId,
        livro,
        capitulo,
        estado: reserva.estado,
        mensagem: `Capítulo ${capitulo} do livro ${livro} iniciado (run ${reserva.sessaoId}).`,
      },
      202,
    )
  })

  app.post('/plot/revisoes-de-ato', async (c) => {
    let corpo: unknown
    try {
      corpo = await c.req.json()
    } catch {
      return c.json({ aceita: false, mensagem: 'O corpo precisa ser um JSON válido, por exemplo {"livro":"meu-livro","ato":"ato1"}.' }, 400)
    }
    const entrada = iniciarRevisaoDeAtoSchema.safeParse(corpo)
    if (!entrada.success) {
      return c.json({ aceita: false, mensagem: entrada.error.issues[0]?.message ?? 'Entrada inválida para iniciar revisão de ato.' }, 400)
    }
    const { livro, ato, aplicar, tetoVoltas } = entrada.data
    let reserva: RunRegistrada
    try {
      reserva = await reservarComReconciliacao({
        tipo: 'revisao-de-ato',
        livro,
        payload: {
          livro,
          ato,
          ...(aplicar !== undefined ? { aplicar } : {}),
          ...(tetoVoltas !== undefined ? { tetoVoltas } : {}),
          fase: 'inicio',
          avisos: [],
        },
      })
    } catch (erro) {
      if (erro instanceof ConflitoDeLivroError) {
        return c.json({ aceita: false, mensagem: erro.message, runAtiva: erro.ativa ? resumirRun(erro.ativa) : undefined }, 409)
      }
      throw erro
    }

    try {
      const enviado = await inngest.send({
        name: EVENTOS.executarRevisaoDeAto,
        data: {
          sessaoId: reserva.sessaoId,
          livro,
          ato,
          ...(aplicar !== undefined ? { aplicar } : {}),
          ...(tetoVoltas !== undefined ? { tetoVoltas } : {}),
          origem: 'inicio',
          chaveSingleton: `revisao-de-ato:${livro}:${reserva.sessaoId}`,
        },
      })
      const eventId = extrairIdEvento(enviado)
      if (eventId) await registrarEventoEnviado(reserva.sessaoId, eventId)
    } catch (erro) {
      await liberarReservaPorFalhaDeEnvio(reserva.sessaoId, `Falha ao enviar evento ao Inngest: ${erro instanceof Error ? erro.message : String(erro)}`)
      return c.json({ aceita: false, mensagem: 'Não foi possível iniciar a revisão de ato no servidor Inngest.' }, 502)
    }

    return c.json(
      {
        aceita: true,
        runId: reserva.sessaoId,
        sessaoId: reserva.sessaoId,
        livro,
        ato,
        estado: reserva.estado,
        mensagem: `Revisão do ato ${ato} do livro ${livro} iniciada (run ${reserva.sessaoId}).`,
      },
      202,
    )
  })

  app.post('/plot/decidir', async (c) => {
    const recusa = (mensagem: string) => c.json({ aceita: false, mensagem }, 400)
    let corpo: unknown
    try {
      corpo = await c.req.json()
    } catch {
      return recusa('O corpo precisa ser um JSON, por exemplo {"livro":"meu-livro","decisao":"aceitar"}. Nada foi alterado; o capítulo continua esperando.')
    }
    const entrada = decidirEntradaSchema.safeParse(corpo)
    if (!entrada.success) {
      return recusa(`${entrada.error.issues[0]?.message ?? 'Entrada inválida.'} Nada foi alterado; o capítulo continua esperando.`)
    }
    const { livro, decisao, nota, arquivo } = entrada.data
    let registrada
    try {
      registrada = await registrarDecisaoDoAutor(
        livro,
        { decisao, ...(nota === undefined ? {} : { nota }), ...(arquivo === undefined ? {} : { arquivo }) },
        {
          validarCopia: async ({ livro: idLivro, arquivo: caminho, candidato }) => {
            await lerCopiaAutoral(idLivro, caminho, candidato)
          },
        },
      )
    } catch (erro) {
      if (erro instanceof DecisaoRecusadaError) return recusa(erro.message)
      throw erro
    }

    try {
      const enviado = await inngest.send({
        name: EVENTOS.executarCapitulo,
        data: {
          sessaoId: registrada.sessaoId,
          livro: registrada.livro,
          capitulo: registrada.capitulo,
          origem: 'decisao',
          parte: 0,
          chaveSingleton: `${registrada.sessaoId}:dec:${registrada.ciclo}:${Date.now()}`,
        },
      })
      const eventId = extrairIdEvento(enviado)
      if (eventId) await registrarEventoEnviado(registrada.sessaoId, eventId)
    } catch (erro) {
      await reverterDecisaoPorFalhaDeEnvio(registrada)
      return c.json({ aceita: false, mensagem: `Falha ao acionar continuação no Inngest: ${erro instanceof Error ? erro.message : String(erro)}` }, 502)
    }

    return c.json(
      {
        aceita: true,
        mensagem: `Decisão registrada no livro ${livro}. A run ${registrada.sessaoId} segue em segundo plano: leia o estado dela para ver o resultado.`,
        runId: registrada.sessaoId,
      },
      202,
    )
  })

  app.get('/plot/runs', async (c) => {
    const livro = c.req.query('livro') || undefined
    const tipo = c.req.query('tipo') || undefined
    const estado = c.req.query('estado') || undefined
    const runs = await listarRunsLocais({ livro, tipo, estado })
    return c.json({ runs: runs.map((r) => resumirRun(r)) })
  })

  app.post('/plot/livros', async (c) => {
    let corpo: unknown
    try {
      corpo = await c.req.json()
    } catch {
      return c.json({ aceita: false, mensagem: 'O corpo precisa ser um JSON válido, por exemplo {"livro":"meu-livro"}.' }, 400)
    }
    const entrada = iniciarLivroSchema.safeParse(corpo)
    if (!entrada.success) {
      return c.json({ aceita: false, mensagem: entrada.error.issues[0]?.message ?? 'Entrada inválida para iniciar livro.' }, 400)
    }
    const { livro } = entrada.data
    let reserva: RunRegistrada
    try {
      reserva = await reservarComReconciliacao({
        tipo: 'livro',
        livro,
        payload: {
          livro,
          fase: 'inicio',
          avisos: [],
          capitulosAceitos: [],
          capitulosRestantes: [],
          atosRevisados: [],
          filaRevisoesAto: [],
          riscosEGostos: [],
        },
      })
    } catch (erro) {
      if (erro instanceof ConflitoDeLivroError) {
        return c.json({ aceita: false, mensagem: erro.message, runAtiva: erro.ativa ? resumirRun(erro.ativa) : undefined }, 409)
      }
      throw erro
    }

    try {
      const enviado = await inngest.send({
        name: EVENTOS.avancarLivro,
        data: { sessaoId: reserva.sessaoId, livro, origem: 'inicio' },
      })
      const eventId = extrairIdEvento(enviado)
      if (eventId) await registrarEventoEnviado(reserva.sessaoId, eventId)
    } catch (erro) {
      await liberarReservaPorFalhaDeEnvio(reserva.sessaoId, `Falha ao enviar evento ao Inngest: ${erro instanceof Error ? erro.message : String(erro)}`)
      return c.json({ aceita: false, mensagem: 'Não foi possível iniciar o livro no servidor Inngest.' }, 502)
    }

    return c.json(
      {
        aceita: true,
        runId: reserva.sessaoId,
        sessaoId: reserva.sessaoId,
        livro,
        estado: reserva.estado,
        mensagem: `Esteira do livro ${livro} iniciada (run ${reserva.sessaoId}).`,
      },
      202,
    )
  })

  app.get('/plot/livros/:livro', async (c) => {
    await limparReservasExpiradas()
    const livro = c.req.param('livro')
    const run = await obterRunLivroRecente(livro)
    if (!run) return c.json({ encontrada: false, mensagem: `Nenhuma esteira de livro encontrada para "${livro}".` }, 404)
    const p = (run.payload as Partial<PayloadLivro> | undefined) ?? {}
    const subrunAtiva = typeof p.subrunAtivaId === 'string' ? await obterRunLocal(p.subrunAtivaId) : undefined
    return c.json({
      ...resumirRun(run, true),
      progresso: {
        capitulosAceitos: p.capitulosAceitos ?? [],
        capitulosRestantes: p.capitulosRestantes ?? [],
        atosRevisados: p.atosRevisados ?? [],
        filaRevisoesAto: p.filaRevisoesAto ?? [],
        pausaSolicitada: Boolean(p.pausaSolicitada),
      },
      ...(subrunAtiva ? { subrunAtiva: resumirRun(subrunAtiva, true) } : {}),
      // A sub-run (capítulo ou revisão) dorme no Inngest esperando a cota voltar: o livro diz qual CLI e até quando.
      ...(run.estado === 'em_execucao' && subrunAtiva?.aguardandoCota ? { aguardandoCota: subrunAtiva.aguardandoCota } : {}),
    })
  })

  // Consumo real (tokens, cache e custo) de cada chamada paga do livro, somado por capítulo e por papel (consumo.ts).
  app.get('/plot/livros/:livro/consumo', async (c) => c.json(await consumoDoLivro(c.req.param('livro'))))

  // Acorda na hora as runs que esperam a cota de uma CLI (espera-de-cota.ts: `step.waitForEvent` do evento
  // `plot/cota.liberada`). Sem corpo, vale `claude`. Quem espera continua esperando até a hora prevista se ninguém chamar.
  app.post('/plot/cota/liberar', async (c) => {
    const texto = await c.req.text()
    let corpo: unknown = {}
    if (texto.trim()) {
      try {
        corpo = JSON.parse(texto)
      } catch {
        return c.json({ aceita: false, mensagem: 'O corpo precisa ser um JSON válido, por exemplo {"cli":"claude"}.' }, 400)
      }
    }
    const entrada = z.object({ cli: z.string().trim().min(1).default('claude') }).safeParse(corpo)
    if (!entrada.success) return c.json({ aceita: false, mensagem: 'Corpo inválido: use {"cli":"claude"}.' }, 400)
    const { cli } = entrada.data
    const banco = await prepararTabelaRuns()
    const aguardando = await banco.execute({
      sql: `SELECT cota_info FROM plot_runs WHERE cota_ate IS NOT NULL AND estado = 'em_execucao'`,
      args: [],
    })
    const runsAguardando = aguardando.rows.filter((linha) => {
      try {
        return (JSON.parse(String(linha.cota_info)) as { cli?: string }).cli === cli
      } catch {
        return false
      }
    }).length
    try {
      await inngest.send({ name: EVENTO_COTA_LIBERADA, data: { cli } })
    } catch (erro) {
      return c.json({ aceita: false, mensagem: `Falha ao enviar o evento ao Inngest: ${erro instanceof Error ? erro.message : String(erro)}` }, 502)
    }
    return c.json(
      {
        aceita: true,
        cli,
        runsAguardando,
        mensagem: `Evento ${EVENTO_COTA_LIBERADA} enviado para ${cli}; ${runsAguardando} run(s) estavam aguardando a cota.`,
      },
      202,
    )
  })

  app.post('/plot/livros/:livro/pausar', async (c) => {
    const livro = c.req.param('livro')
    try {
      const atualizada = await solicitarPausaLivro(livro)
      const p = (atualizada.payload as Partial<PayloadLivro> | undefined) ?? {}
      return c.json({
        ok: true,
        runId: atualizada.sessaoId,
        sessaoId: atualizada.sessaoId,
        livro,
        estado: atualizada.estado,
        pausaSolicitada: Boolean(p.pausaSolicitada),
        mensagem:
          atualizada.estado === 'pausado'
            ? `Livro ${livro} já está pausado (run ${atualizada.sessaoId}).`
            : `Pausa solicitada para o livro ${livro}: vai parar no próximo ponto seguro (run ${atualizada.sessaoId}).`,
      })
    } catch (erro) {
      if (erro instanceof RunNaoEncontradaError) return c.json({ ok: false, mensagem: erro.message }, 404)
      throw erro
    }
  })

  async function executarRetomada(c: any, id: string) {
    let run: RunRegistrada
    let estadoAnterior: RunRegistrada['estado'] | undefined
    try {
      const retomada = await retomarComReconciliacao(id)
      run = retomada.run
      estadoAnterior = retomada.estadoAnterior
    } catch (erro) {
      if (erro instanceof RunNaoEncontradaError) return c.json({ aceita: false, mensagem: erro.message }, 404)
      if (erro instanceof ConflitoDeLivroError || erro instanceof RetomadaRecusadaError) {
        return c.json({ aceita: false, mensagem: erro.message }, 409)
      }
      throw erro
    }

    const ehLivro = run.tipo === 'livro'
    const ehRevisaoDeAto = run.tipo === 'revisao-de-ato'
    const payloadAto = ehRevisaoDeAto ? (run.payload as { ato?: string; aplicar?: boolean; tetoVoltas?: number } | undefined) : undefined
    const ato = ehRevisaoDeAto ? String(payloadAto?.ato ?? '') : undefined
    const capitulo =
      !ehLivro && !ehRevisaoDeAto ? run.capitulo ?? String((run.payload as { capitulo?: string } | undefined)?.capitulo ?? '') : undefined
    const chaveSingleton = `${run.sessaoId}:ret:${Date.now()}`
    // Sub-run de uma esteira de livro: o onFailure só avisa o livro se o evento trouxer o livroSessaoId.
    const livroSessaoIdDaSub =
      !ehLivro && typeof run.payload?.livroSessaoId === 'string' ? (run.payload.livroSessaoId as string) : undefined

    try {
      const enviado = ehLivro
        ? await inngest.send({
            name: EVENTOS.avancarLivro,
            data: { sessaoId: run.sessaoId, livro: run.livro, origem: 'retomada' },
          })
        : ehRevisaoDeAto
          ? await inngest.send({
              name: EVENTOS.executarRevisaoDeAto,
              data: {
                sessaoId: run.sessaoId,
                livro: run.livro,
                ato: ato!,
                ...(payloadAto?.aplicar !== undefined ? { aplicar: payloadAto.aplicar } : {}),
                ...(payloadAto?.tetoVoltas !== undefined ? { tetoVoltas: payloadAto.tetoVoltas } : {}),
                origem: 'retomar',
                chaveSingleton,
                ...(livroSessaoIdDaSub ? { livroSessaoId: livroSessaoIdDaSub } : {}),
              },
            })
          : await inngest.send({
              name: EVENTOS.executarCapitulo,
              data: {
                sessaoId: run.sessaoId,
                livro: run.livro,
                capitulo: capitulo!,
                origem: 'retomar',
                parte: 0,
                chaveSingleton,
                ...(livroSessaoIdDaSub ? { livroSessaoId: livroSessaoIdDaSub } : {}),
              },
            })
      const eventId = extrairIdEvento(enviado)
      if (eventId) await registrarEventoEnviado(run.sessaoId, eventId)
    } catch (erro) {
      await reverterRetomadaPorFalhaDeEnvio(run.sessaoId, estadoAnterior ?? 'falhou')
      return c.json({ aceita: false, mensagem: `Falha ao retomar no Inngest: ${erro instanceof Error ? erro.message : String(erro)}` }, 502)
    }

    return c.json(
      {
        aceita: true,
        runId: run.sessaoId,
        sessaoId: run.sessaoId,
        livro: run.livro,
        ...(ehRevisaoDeAto ? { ato } : ehLivro ? {} : { capitulo }),
        mensagem: ehLivro
          ? `Retomada da esteira do livro ${run.livro} (${run.sessaoId}) iniciada.`
          : ehRevisaoDeAto
            ? `Retomada da revisão de ato ${run.sessaoId} iniciada.`
            : `Retomada da run ${run.sessaoId} iniciada.`,
      },
      202,
    )
  }

  app.post('/plot/livros/:livro/retomar', async (c) => {
    await limparReservasExpiradas()
    const livro = c.req.param('livro')
    const alvo = (await obterRunLivroAtiva(livro)) ?? (await obterRunLivroRecente(livro))
    if (!alvo) return c.json({ aceita: false, mensagem: `O livro ${livro} não tem esteira de livro para retomar.` }, 404)
    return executarRetomada(c, alvo.sessaoId)
  })

  app.get('/plot/runs/:id', async (c) => {
    await limparReservasExpiradas()
    const run = await obterRunLocal(c.req.param('id'))
    if (!run) return c.json({ encontrada: false, mensagem: `Run não encontrada: ${c.req.param('id')}.` }, 404)
    return c.json(resumirRun(run, true))
  })

  app.post('/plot/runs/:id/retomar', (c) => executarRetomada(c, c.req.param('id')))

  async function propagarCancelamentoNoInngest(cancelada: Awaited<ReturnType<typeof cancelarRunLocal>>) {
    if (cancelada.estadoAnterior !== 'esperando_autor' && cancelada.estadoAnterior !== 'pausado') {
      const eventoCancelar =
        cancelada.tipo === 'livro'
          ? EVENTOS.cancelarLivro
          : cancelada.tipo === 'revisao-de-ato'
            ? EVENTOS.cancelarRevisaoDeAto
            : EVENTOS.cancelarCapitulo
      const data =
        cancelada.tipo === 'livro'
          ? { sessaoId: cancelada.sessaoId, livro: cancelada.livro }
          : { sessaoId: cancelada.sessaoId }
      await inngest.send({ name: eventoCancelar, data }).catch((erro) => {
        console.warn(
          `Erro ao enviar evento de cancelamento ${eventoCancelar} para ${cancelada.sessaoId}: ${erro instanceof Error ? erro.message : String(erro)}`,
        )
      })
      if (cancelada.inngestRunId) await cancelarNaApiInngest(cancelada.inngestRunId)
    }
  }

  app.post('/plot/runs/:id/cancelar', async (c) => {
    const id = c.req.param('id')
    let cancelada
    try {
      cancelada = await cancelarRunLocal(id)
    } catch (erro) {
      if (erro instanceof RunNaoEncontradaError) return c.json({ cancelada: false, mensagem: erro.message }, 404)
      if (erro instanceof CancelamentoRecusadoError) return c.json({ cancelada: false, mensagem: erro.message }, 409)
      throw erro
    }

    await propagarCancelamentoNoInngest(cancelada)
    if (cancelada.subrunAtivaId) {
      try {
        const subCancelada = await cancelarRunLocal(cancelada.subrunAtivaId)
        await propagarCancelamentoNoInngest(subCancelada)
      } catch {
        // Sub-run já podia estar encerrada; ignora com segurança.
      }
    }

    return c.json({
      cancelada: true,
      runId: cancelada.sessaoId,
      estado: 'cancelado',
      mensagem: `Run ${cancelada.sessaoId} cancelada.`,
    })
  })

  app.post('/plot/limpar-indisponibilidade', async (c) => {
    let corpo: unknown
    try {
      corpo = await c.req.json()
    } catch {
      corpo = undefined
    }
    const cli = corpo && typeof corpo === 'object' ? (corpo as { cli?: unknown }).cli : undefined
    if (typeof cli !== 'string' || !CLIS.includes(cli)) {
      return c.json(
        {
          limpada: false,
          mensagem: `Informe a CLI no campo "cli": ${CLIS.join(', ')}. Marcadas agora: ${(await marcas()).map((m) => m.cli).join(', ') || 'nenhuma'}.`,
        },
        400,
      )
    }
    const limpada = await limpar(cli)
    return c.json({ limpada, mensagem: limpada ? `CLI ${cli} liberada.` : `A CLI ${cli} não estava marcada.` })
  })

  app.get('/health', async (c) => {
    await inicializarBanco()
    await prepararTabelaRuns()
    return c.json({ ok: true, app: INNGEST_APP_ID, porta: PORTA_APP, inngest: URL_INNGEST, conexaoInngest: estadoDaConexaoInngest() })
  })

  app.notFound((c) => c.json({ erro: 'rota não encontrada' }, 404))

  return app
}

export function criarServidor(): ServerType {
  const app = criarAppHono()
  const servidor = createAdaptorServer({ fetch: app.fetch }) as Server
  servidor.requestTimeout = REQUEST_TIMEOUT_MS
  servidor.headersTimeout = HEADERS_TIMEOUT_MS
  return servidor
}

export function iniciarServidor(): Promise<ServerType> {
  const servidor = criarServidor()
  return new Promise((resolve, reject) => {
    servidor.once('error', reject)
    servidor.listen(PORTA_APP, '127.0.0.1', () => resolve(servidor))
  })
}
