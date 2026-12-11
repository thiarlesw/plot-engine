// Gestão de runs, reservas atômicas por (livro, tipo), expiração de órfãs e decisões do autor no SQLite do motor.
import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import { prepararTabelaRuns } from './ciclo-estado'
import { INNGEST_SIGNING_KEY, URL_INNGEST } from './cliente'
import { DesligamentoDoMotorError, marcarMotorEncerrando, motorEncerrando } from './desligamento'
import { prepararTabelaDecisoes, type DecisaoDoAutor } from './espera-decisao'

export type TipoDeRun = 'capitulo' | 'revisao-de-ato' | 'livro'
export type EstadoDeRun =
  | 'reservada'
  | 'em_execucao'
  | 'esperando_autor'
  | 'pausado'
  | 'concluido'
  | 'descartado'
  | 'falhou'
  | 'cancelado'
  | 'expirada'

export const ESTADOS_ATIVOS: readonly EstadoDeRun[] = ['reservada', 'em_execucao', 'esperando_autor']
export const ESTADOS_ATIVOS_LIVRO: readonly EstadoDeRun[] = ['reservada', 'em_execucao', 'esperando_autor', 'pausado']
export const ESTADOS_RETOMAVEIS: readonly EstadoDeRun[] = ['falhou', 'expirada', 'cancelado']
export const ESTADOS_RETOMAVEIS_LIVRO: readonly EstadoDeRun[] = ['pausado', 'esperando_autor', 'falhou', 'expirada', 'cancelado']
export const RESERVA_TTL_PADRAO_MS = 30_000
export const TAMANHO_MAXIMO_DA_NOTA = 4000

export const decisaoSchema = z.enum(['aceitar', 'nova-rodada', 'descartar', 'editar'])
export const decisaoDoAutorSchema = z
  .object({
    decisao: decisaoSchema,
    nota: z
      .string({ error: 'Decisão inválida: a nota ao revisor precisa ser um texto.' })
      .max(TAMANHO_MAXIMO_DA_NOTA, `A nota ao revisor passa de ${TAMANHO_MAXIMO_DA_NOTA} caracteres: encurte-a.`)
      .optional(),
    arquivo: z
      .string({ error: 'Informe o caminho relativo da cópia editada em "arquivo".' })
      .min(1, 'Informe o caminho relativo da cópia editada em "arquivo".')
      .optional(),
  })
  .superRefine((d, ctx) => {
    if (d.decisao === 'editar' && !d.arquivo?.trim()) {
      ctx.addIssue({ code: 'custom', path: ['arquivo'], message: 'Informe o caminho relativo da cópia editada em "arquivo".' })
    }
    if (d.decisao !== 'editar' && d.arquivo !== undefined) {
      ctx.addIssue({ code: 'custom', path: ['arquivo'], message: 'Só informe "arquivo" quando a decisão for "editar".' })
    }
  })

export type RunRegistrada = {
  sessaoId: string
  tipo: TipoDeRun
  livro: string
  capitulo?: string
  ciclo: number
  estado: EstadoDeRun
  payload?: Record<string, unknown>
  inngestRunId?: string
  inngestEventId?: string
  reservadoAte?: string
  /** Espera de cota (429) gravada pela run (inngest/espera-de-cota.ts); só vale enquanto a run está em execução. */
  aguardandoCota?: { cli: string; motivo: string; ate: string; tentativa: number; desde: string }
  criadoEm: string
  atualizadoEm: string
}

export class ConflitoDeLivroError extends Error {
  readonly ativa?: RunRegistrada
  constructor(mensagem: string, ativa?: RunRegistrada) {
    super(mensagem)
    this.name = 'ConflitoDeLivroError'
    this.ativa = ativa
  }
}
export class DecisaoRecusadaError extends Error {
  constructor(mensagem: string) {
    super(mensagem)
    this.name = 'DecisaoRecusadaError'
  }
}
export class RunNaoEncontradaError extends Error {
  constructor(mensagem: string) {
    super(mensagem)
    this.name = 'RunNaoEncontradaError'
  }
}
export class RetomadaRecusadaError extends Error {
  constructor(mensagem: string) {
    super(mensagem)
    this.name = 'RetomadaRecusadaError'
  }
}
export class CancelamentoRecusadoError extends Error {
  constructor(mensagem: string) {
    super(mensagem)
    this.name = 'CancelamentoRecusadoError'
  }
}
export class ExecucaoInterrompidaError extends Error {
  constructor(mensagem: string) {
    super(mensagem)
    this.name = 'ExecucaoInterrompidaError'
  }
}

export function ttlDaReservaMs(): number {
  const bruto = process.env.PLOT_RESERVA_TTL_MS
  if (!bruto) return RESERVA_TTL_PADRAO_MS
  const valor = Number(bruto)
  return Number.isFinite(valor) && valor > 0 ? valor : RESERVA_TTL_PADRAO_MS
}

const COLUNAS =
  'sessao_id, tipo, livro, capitulo, ciclo, estado, payload, inngest_run_id, inngest_event_id, reservado_ate, cota_info, criado_em, atualizado_em'

function daLinha(linha: Record<string, unknown>): RunRegistrada {
  const payloadBruto = linha.payload === null || linha.payload === undefined ? undefined : (JSON.parse(String(linha.payload)) as Record<string, unknown>)
  return {
    sessaoId: String(linha.sessao_id),
    tipo: String(linha.tipo) as TipoDeRun,
    livro: String(linha.livro),
    ...(linha.capitulo === null || linha.capitulo === undefined ? {} : { capitulo: String(linha.capitulo) }),
    ciclo: Number(linha.ciclo),
    estado: String(linha.estado) as EstadoDeRun,
    ...(payloadBruto === undefined ? {} : { payload: payloadBruto }),
    ...(linha.inngest_run_id === null || linha.inngest_run_id === undefined ? {} : { inngestRunId: String(linha.inngest_run_id) }),
    ...(linha.inngest_event_id === null || linha.inngest_event_id === undefined ? {} : { inngestEventId: String(linha.inngest_event_id) }),
    ...(linha.reservado_ate === null || linha.reservado_ate === undefined ? {} : { reservadoAte: String(linha.reservado_ate) }),
    ...(linha.cota_info === null || linha.cota_info === undefined || String(linha.estado) !== 'em_execucao'
      ? {}
      : { aguardandoCota: JSON.parse(String(linha.cota_info)) as NonNullable<RunRegistrada['aguardandoCota']> }),
    criadoEm: String(linha.criado_em),
    atualizadoEm: String(linha.atualizado_em),
  }
}

function ehConflitoUnico(erro: unknown): boolean {
  if (!(erro instanceof Error)) return false
  const codigo = (erro as { code?: unknown }).code
  return codigo === 'SQLITE_CONSTRAINT' || codigo === 'SQLITE_CONSTRAINT_UNIQUE' || /UNIQUE constraint failed/i.test(erro.message)
}

/** Expira apenas reservas órfãs cujo evento não foi aceito pelo Inngest (`inngest_event_id IS NULL`). */
export async function limparReservasExpiradas(agora = new Date()): Promise<number> {
  const banco = await prepararTabelaRuns()
  const iso = agora.toISOString()
  const r = await banco.execute({
    sql: `UPDATE plot_runs
          SET estado = 'expirada', atualizado_em = ?
          WHERE estado = 'reservada'
            AND inngest_event_id IS NULL
            AND reservado_ate IS NOT NULL
            AND reservado_ate <= ?`,
    args: [iso, iso],
  })
  return r.rowsAffected
}

export type ConsultorDeRunsDoEvento = (eventId: string) => Promise<Array<{ status: string }> | undefined>

async function consultarRunsNoInngest(eventId: string): Promise<Array<{ status: string }> | undefined> {
  try {
    const r = await fetch(`${URL_INNGEST}/v2/events/${encodeURIComponent(eventId)}/runs?limit=40`, {
      headers: {
        'content-type': 'application/json',
        ...(INNGEST_SIGNING_KEY ? { authorization: `Bearer ${INNGEST_SIGNING_KEY}` } : {}),
      },
    })
    if (!r.ok) return undefined
    const corpo = (await r.json()) as { data?: Array<{ status?: unknown }> | null }
    if (!corpo || typeof corpo !== 'object') return undefined
    if (corpo.data === undefined || corpo.data === null) return []
    if (!Array.isArray(corpo.data)) return undefined
    return corpo.data.map((item) => ({ status: String(item.status ?? '') }))
  } catch {
    return undefined
  }
}

/**
 * Reconcilia reservas com evento aceito cujo TTL já passou consultando o Inngest.
 * Nunca expira pelo relógio: só marca `expirada` se o Inngest responder e confirmar que não há run.
 */
export async function reconciliarReservasComInngest(
  consultar: ConsultorDeRunsDoEvento = consultarRunsNoInngest,
  agora = new Date(),
): Promise<number> {
  const banco = await prepararTabelaRuns()
  const iso = agora.toISOString()
  const candidatas = await banco.execute({
    sql: `SELECT sessao_id, inngest_event_id FROM plot_runs
          WHERE estado = 'reservada'
            AND inngest_event_id IS NOT NULL
            AND reservado_ate IS NOT NULL
            AND reservado_ate <= ?`,
    args: [iso],
  })
  let expiradas = 0
  for (const row of candidatas.rows) {
    const sessaoId = String(row.sessao_id)
    const eventId = String(row.inngest_event_id)
    const runs = await consultar(eventId)
    if (!runs) continue
    const temRunReal = runs.some((r) => r.status !== 'SKIPPED')
    if (temRunReal) continue
    const u = await banco.execute({
      sql: `UPDATE plot_runs
            SET estado = 'expirada', atualizado_em = ?
            WHERE sessao_id = ? AND estado = 'reservada' AND inngest_event_id = ?`,
      args: [new Date().toISOString(), sessaoId, eventId],
    })
    expiradas += u.rowsAffected
  }
  return expiradas
}

function estadosAtivosPara(tipo: TipoDeRun): readonly EstadoDeRun[] {
  return tipo === 'livro' ? ESTADOS_ATIVOS_LIVRO : ESTADOS_ATIVOS
}

function artigoParaTipo(tipo: TipoDeRun): string {
  if (tipo === 'capitulo') return 'um capítulo'
  if (tipo === 'revisao-de-ato') return 'uma revisão de ato'
  return 'uma esteira de livro'
}

async function buscarAtiva(livro: string, tipo: TipoDeRun): Promise<RunRegistrada | undefined> {
  const banco = await prepararTabelaRuns()
  const estados = estadosAtivosPara(tipo)
  const placeholders = estados.map(() => '?').join(', ')
  const r = await banco.execute({
    sql: `SELECT ${COLUNAS} FROM plot_runs
          WHERE livro = ? AND tipo = ? AND estado IN (${placeholders})
          LIMIT 1`,
    args: [livro, tipo, ...estados],
  })
  return r.rows[0] ? daLinha(r.rows[0]) : undefined
}

function mensagemDeConflito(livro: string, tipo: TipoDeRun, ativa?: RunRegistrada): string {
  const artigoNome = artigoParaTipo(tipo)
  if (ativa?.estado === 'esperando_autor') {
    return `O livro ${livro} já tem ${artigoNome} esperando o autor (run ${ativa.sessaoId}). Decida ou cancele antes de iniciar outro.`
  }
  if (ativa?.estado === 'pausado') {
    return `O livro ${livro} já tem ${artigoNome} pausado (run ${ativa.sessaoId}). Retome ou cancele antes de iniciar outro.`
  }
  return `O livro ${livro} já tem ${artigoNome} em andamento (run ${ativa?.sessaoId ?? 'ativa'}, ${ativa?.estado ?? 'em andamento'}).`
}

/** Reserva atomicamente a vaga `(livro, tipo)` antes de enviar o evento ao Inngest. */
export async function reservarRun(args: {
  tipo: TipoDeRun
  livro: string
  capitulo?: string
  livroSessaoId?: string
  payload?: Record<string, unknown>
  ttlMs?: number
}): Promise<RunRegistrada> {
  await limparReservasExpiradas()
  const banco = await prepararTabelaRuns()
  const sessaoId = randomUUID()
  const agora = new Date()
  const agoraIso = agora.toISOString()
  const reservadoAte = new Date(agora.getTime() + (args.ttlMs ?? ttlDaReservaMs())).toISOString()
  const clausulaConflito =
    args.tipo === 'livro'
      ? `NOT EXISTS (
           SELECT 1 FROM plot_runs
           WHERE livro = ? AND tipo IN ('capitulo', 'revisao-de-ato') AND estado IN ('reservada', 'em_execucao', 'esperando_autor')
         )`
      : `NOT EXISTS (
           SELECT 1 FROM plot_runs
           WHERE livro = ? AND tipo = 'livro' AND estado IN ('reservada', 'em_execucao', 'esperando_autor', 'pausado')
             AND (? IS NULL OR sessao_id != ?)
         )`
  const argsConflito =
    args.tipo === 'livro'
      ? [args.livro]
      : [args.livro, args.livroSessaoId ?? null, args.livroSessaoId ?? null]

  try {
    const r = await banco.execute({
      sql: `INSERT INTO plot_runs (
              sessao_id, tipo, livro, capitulo, ciclo, alvo, teto, estado, payload, reservado_ate, criado_em, atualizado_em
            )
            SELECT ?, ?, ?, ?, 0, 0, 0, 'reservada', ?, ?, ?, ?
            WHERE ${clausulaConflito}`,
      args: [
        sessaoId,
        args.tipo,
        args.livro,
        args.capitulo ?? null,
        args.payload === undefined ? null : JSON.stringify(args.payload),
        reservadoAte,
        agoraIso,
        agoraIso,
        ...argsConflito,
      ],
    })
    if (r.rowsAffected === 0) {
      if (args.tipo === 'livro') {
        const sub = await banco.execute({
          sql: `SELECT ${COLUNAS} FROM plot_runs
                WHERE livro = ? AND tipo IN ('capitulo', 'revisao-de-ato') AND estado IN ('reservada', 'em_execucao', 'esperando_autor')
                LIMIT 1`,
          args: [args.livro],
        })
        const ativa = sub.rows[0] ? daLinha(sub.rows[0]) : undefined
        throw new ConflitoDeLivroError(
          `O livro ${args.livro} já tem ${ativa ? artigoParaTipo(ativa.tipo) : 'outra run'} ativo (run ${ativa?.sessaoId ?? 'ativa'}, ${ativa?.estado ?? 'em andamento'}). Conclua ou cancele antes de iniciar a esteira do livro.`,
          ativa,
        )
      }
      const ativaLivro = await buscarAtiva(args.livro, 'livro')
      throw new ConflitoDeLivroError(
        `O livro ${args.livro} já tem uma esteira de livro ativa (run ${ativaLivro?.sessaoId ?? 'ativa'}, ${ativaLivro?.estado ?? 'em andamento'}). Use /plot/livros ou cancele a esteira antes de rodar avulso.`,
        ativaLivro,
      )
    }
  } catch (erro) {
    if (ehConflitoUnico(erro)) {
      const ativa = await buscarAtiva(args.livro, args.tipo)
      throw new ConflitoDeLivroError(mensagemDeConflito(args.livro, args.tipo, ativa), ativa)
    }
    throw erro
  }
  const criada = await obterRunLocal(sessaoId)
  if (!criada) throw new Error(`Reserva não gravada: ${sessaoId}`)
  return criada
}

export async function registrarEventoEnviado(sessaoId: string, eventId: string): Promise<void> {
  const banco = await prepararTabelaRuns()
  await banco.execute({
    sql: `UPDATE plot_runs SET inngest_event_id = ?, atualizado_em = ? WHERE sessao_id = ?`,
    args: [eventId, new Date().toISOString(), sessaoId],
  })
}

/** Libera imediatamente a reserva se o envio ao servidor Inngest falhou na rota. */
export async function liberarReservaPorFalhaDeEnvio(sessaoId: string, motivo: string): Promise<void> {
  const banco = await prepararTabelaRuns()
  const atual = await obterRunLocal(sessaoId)
  if (!atual || atual.estado !== 'reservada') return
  const payload = { ...(atual.payload ?? {}), erro: motivo }
  await banco.execute({
    sql: `UPDATE plot_runs
          SET estado = 'falhou', reservado_ate = NULL, payload = ?, atualizado_em = ?
          WHERE sessao_id = ? AND estado = 'reservada'`,
    args: [JSON.stringify(payload), new Date().toISOString(), sessaoId],
  })
}

export async function obterRunLocal(sessaoId: string): Promise<RunRegistrada | undefined> {
  const banco = await prepararTabelaRuns()
  const r = await banco.execute({ sql: `SELECT ${COLUNAS} FROM plot_runs WHERE sessao_id = ?`, args: [sessaoId] })
  return r.rows[0] ? daLinha(r.rows[0]) : undefined
}

export async function obterRunLivroAtiva(livro: string): Promise<RunRegistrada | undefined> {
  await limparReservasExpiradas()
  return buscarAtiva(livro, 'livro')
}

export async function obterRunLivroRecente(livro: string): Promise<RunRegistrada | undefined> {
  await limparReservasExpiradas()
  const banco = await prepararTabelaRuns()
  const r = await banco.execute({
    sql: `SELECT ${COLUNAS} FROM plot_runs
          WHERE livro = ? AND tipo = 'livro'
          ORDER BY criado_em DESC, rowid DESC
          LIMIT 1`,
    args: [livro],
  })
  return r.rows[0] ? daLinha(r.rows[0]) : undefined
}

export async function listarRunsLocais(filtros: { livro?: string; tipo?: string; estado?: string } = {}): Promise<RunRegistrada[]> {
  await limparReservasExpiradas()
  const banco = await prepararTabelaRuns()
  const condicoes: string[] = [`tipo IN ('capitulo', 'revisao-de-ato', 'livro')`]
  const args: string[] = []
  if (filtros.livro) {
    condicoes.push('livro = ?')
    args.push(filtros.livro)
  }
  if (filtros.tipo) {
    condicoes.push('tipo = ?')
    args.push(filtros.tipo)
  }
  if (filtros.estado) {
    condicoes.push('estado = ?')
    args.push(filtros.estado)
  }
  const r = await banco.execute({
    sql: `SELECT ${COLUNAS} FROM plot_runs WHERE ${condicoes.join(' AND ')} ORDER BY criado_em DESC, rowid DESC`,
    args,
  })
  return r.rows.map(daLinha)
}

function semErro(payload: Record<string, unknown>): Record<string, unknown> {
  if (!('erro' in payload)) return payload
  const { erro: _descartado, ...resto } = payload
  return resto
}

/** Reivindica a execução quando a função Inngest começa; não expira a própria reserva na fila. */
export async function reivindicarExecucao(sessaoId: string, inngestRunId: string): Promise<RunRegistrada> {
  const banco = await prepararTabelaRuns()
  const r = await banco.execute({
    sql: `UPDATE plot_runs
          SET estado = 'em_execucao', reservado_ate = NULL, inngest_run_id = ?, atualizado_em = ?,
              cota_ate = NULL, cota_info = NULL
          WHERE sessao_id = ?
            AND estado IN ('reservada', 'em_execucao')
            AND (inngest_run_id IS NULL OR inngest_run_id = ?)`,
    args: [inngestRunId, new Date().toISOString(), sessaoId, inngestRunId],
  })
  let atual = await obterRunLocal(sessaoId)
  if (!atual) throw new ExecucaoInterrompidaError(`Run não encontrada: ${sessaoId}`)
  if (r.rowsAffected === 0) {
    throw new ExecucaoInterrompidaError(`Run ${sessaoId} não pode executar no estado "${atual.estado}"`)
  }
  if (atual.payload && 'erro' in atual.payload) {
    const limpo = semErro(atual.payload)
    await banco.execute({
      sql: `UPDATE plot_runs SET payload = ?, atualizado_em = ? WHERE sessao_id = ? AND inngest_run_id = ?`,
      args: [JSON.stringify(limpo), new Date().toISOString(), sessaoId, inngestRunId],
    })
    atual = { ...atual, payload: limpo }
  }
  return atual
}

/**
 * Reivindica a execução da esteira do livro para um novo despertar (`plot/livro.avancar`).
 * Aceita retomar de `reservada`, `em_execucao` ou `esperando_autor`, mas recusa se pausada/encerrada.
 */
export async function reivindicarExecucaoLivro(sessaoId: string, inngestRunId: string): Promise<RunRegistrada> {
  const banco = await prepararTabelaRuns()
  const r = await banco.execute({
    sql: `UPDATE plot_runs
          SET estado = 'em_execucao', reservado_ate = NULL, inngest_run_id = ?, atualizado_em = ?
          WHERE sessao_id = ?
            AND tipo = 'livro'
            AND estado IN ('reservada', 'em_execucao', 'esperando_autor')`,
    args: [inngestRunId, new Date().toISOString(), sessaoId],
  })
  let atual = await obterRunLocal(sessaoId)
  if (!atual) throw new ExecucaoInterrompidaError(`Run de livro não encontrada: ${sessaoId}`)
  if (r.rowsAffected === 0) {
    throw new ExecucaoInterrompidaError(`Esteira do livro ${sessaoId} não pode avançar no estado "${atual.estado}"`)
  }
  if (atual.payload && 'erro' in atual.payload) {
    const limpo = semErro(atual.payload)
    await banco.execute({
      sql: `UPDATE plot_runs SET payload = ?, atualizado_em = ? WHERE sessao_id = ? AND inngest_run_id = ?`,
      args: [JSON.stringify(limpo), new Date().toISOString(), sessaoId, inngestRunId],
    })
    atual = { ...atual, payload: limpo }
  }
  return atual
}

export async function marcarPausadoLivro(
  sessaoId: string,
  payload: Record<string, unknown>,
  inngestRunId?: string,
): Promise<void> {
  const banco = await prepararTabelaRuns()
  const runId = inngestRunId ?? null
  const r = await banco.execute({
    sql: `UPDATE plot_runs
          SET estado = 'pausado', reservado_ate = NULL, inngest_run_id = NULL, payload = ?, atualizado_em = ?
          WHERE sessao_id = ?
            AND tipo = 'livro'
            AND estado IN ('reservada', 'em_execucao')
            AND (? IS NULL OR inngest_run_id IS NULL OR inngest_run_id = ?)`,
    args: [JSON.stringify(semErro(payload)), new Date().toISOString(), sessaoId, runId, runId],
  })
  if (r.rowsAffected === 0) {
    const atual = await obterRunLocal(sessaoId)
    throw new ExecucaoInterrompidaError(`Esteira ${sessaoId} não pode pausar (estado "${atual?.estado ?? 'ausente'}")`)
  }
}

export async function solicitarPausaLivro(livro: string): Promise<RunRegistrada> {
  await limparReservasExpiradas()
  const banco = await prepararTabelaRuns()
  const ativa = await buscarAtiva(livro, 'livro')
  if (!ativa) {
    throw new RunNaoEncontradaError(`O livro ${livro} não tem esteira de livro ativa para pausar.`)
  }
  if (ativa.estado === 'pausado') return ativa
  const novoPayload = { ...(ativa.payload ?? {}), pausaSolicitada: true }
  await banco.execute({
    sql: `UPDATE plot_runs
          SET payload = ?, atualizado_em = ?
          WHERE sessao_id = ? AND estado IN ('reservada', 'em_execucao', 'esperando_autor')`,
    args: [JSON.stringify(novoPayload), new Date().toISOString(), ativa.sessaoId],
  })
  const atualizada = await obterRunLocal(ativa.sessaoId)
  if (!atualizada) throw new RunNaoEncontradaError(`Run ${ativa.sessaoId} desapareceu ao solicitar pausa.`)
  return atualizada
}

/** Confere imediatamente antes de escrever no livro que esta sessão (e esta run do Inngest) continua sendo a dona ativa em `plot_runs`. */
export async function exigirDonaAtiva(sessaoId: string, livro: string, tipo: TipoDeRun, inngestRunId?: string): Promise<void> {
  const atual = await obterRunLocal(sessaoId)
  if (
    !atual ||
    atual.livro !== livro ||
    atual.tipo !== tipo ||
    atual.estado !== 'em_execucao' ||
    (inngestRunId !== undefined && atual.inngestRunId !== undefined && atual.inngestRunId !== inngestRunId)
  ) {
    throw new ExecucaoInterrompidaError(
      `Run ${sessaoId} não é mais a dona ativa de (${livro}, ${tipo}) (estado "${atual?.estado ?? 'ausente'}")`,
    )
  }
}

const controladoresAtivos = new Map<string, Set<AbortController>>()

export function registrarAbortDaSessao(sessaoId: string): { signal: AbortSignal; liberar: () => void } {
  const controller = new AbortController()
  let conjunto = controladoresAtivos.get(sessaoId)
  if (!conjunto) {
    conjunto = new Set()
    controladoresAtivos.set(sessaoId, conjunto)
  }
  conjunto.add(controller)
  // Chamada que começa depois do SIGTERM (o checkpointing segue para o step seguinte na mesma requisição) já nasce
  // abortada: o step falha com o erro de desligamento, retentável, e o Inngest o repete quando o motor volta.
  if (motorEncerrando()) controller.abort(new DesligamentoDoMotorError())
  return {
    signal: controller.signal,
    liberar: () => {
      conjunto?.delete(controller)
      if (conjunto && conjunto.size === 0) controladoresAtivos.delete(sessaoId)
    },
  }
}

/**
 * Aborta todas as chamadas em curso neste processo (encerramento do serviço). O abort chega ao runChild de
 * models/cli-model.ts pelo abortSignal, que manda SIGTERM ao grupo do filho detached e SIGKILL depois do prazo de
 * cortesia. Achado 8 da auditoria contra o Bun (06/12/2026): no SIGTERM o processo saía e os filhos ficavam órfãos.
 * O motivo do abort é `DesligamentoDoMotorError`, não `ExecucaoInterrompidaError`: o desligamento não é cancelamento
 * nem falha da run, e o step tem de ser repetido quando o motor volta (inngest/desligamento.ts, inngest/repeticao.ts).
 */
export function abortarTodasExecucoesLocais(motivo: string): void {
  marcarMotorEncerrando()
  for (const conjunto of controladoresAtivos.values()) {
    for (const controller of conjunto) {
      if (!controller.signal.aborted) controller.abort(new DesligamentoDoMotorError(motivo))
    }
  }
}

/** Quantas chamadas pagas ainda estão em curso neste processo. */
export function execucoesLocaisAtivas(): number {
  let total = 0
  for (const conjunto of controladoresAtivos.values()) total += conjunto.size
  return total
}

export function abortarExecucaoLocal(sessaoId: string, motivo = `Execução da run ${sessaoId} cancelada`): void {
  const conjunto = controladoresAtivos.get(sessaoId)
  if (!conjunto) return
  for (const controller of conjunto) {
    if (!controller.signal.aborted) controller.abort(new ExecucaoInterrompidaError(motivo))
  }
}

export async function salvarCheckpoint(
  sessaoId: string,
  payload: Record<string, unknown>,
  opcoes: { ciclo?: number; inngestRunId?: string; limparInngestRunId?: boolean } = {},
): Promise<void> {
  const banco = await prepararTabelaRuns()
  const runId = opcoes.inngestRunId ?? null
  const r = await banco.execute({
    sql: `UPDATE plot_runs
          SET payload = ?,
              ciclo = COALESCE(?, ciclo),
              inngest_run_id = CASE WHEN ? THEN NULL ELSE inngest_run_id END,
              atualizado_em = ?
          WHERE sessao_id = ?
            AND estado IN ('reservada', 'em_execucao')
            AND (? IS NULL OR inngest_run_id IS NULL OR inngest_run_id = ?)`,
    args: [
      JSON.stringify(semErro(payload)),
      opcoes.ciclo ?? null,
      opcoes.limparInngestRunId ? 1 : 0,
      new Date().toISOString(),
      sessaoId,
      runId,
      runId,
    ],
  })
  if (r.rowsAffected === 0) {
    const atual = await obterRunLocal(sessaoId)
    throw new ExecucaoInterrompidaError(`Run ${sessaoId} interrompida (estado "${atual?.estado ?? 'ausente'}")`)
  }
}

export async function marcarEsperandoAutor(
  sessaoId: string,
  payload: Record<string, unknown>,
  ciclo: number,
  inngestRunId?: string,
): Promise<void> {
  const banco = await prepararTabelaRuns()
  const runId = inngestRunId ?? null
  const r = await banco.execute({
    sql: `UPDATE plot_runs
          SET estado = 'esperando_autor', reservado_ate = NULL, payload = ?, ciclo = ?, atualizado_em = ?
          WHERE sessao_id = ?
            AND estado IN ('reservada', 'em_execucao')
            AND (? IS NULL OR inngest_run_id IS NULL OR inngest_run_id = ?)`,
    args: [JSON.stringify(semErro(payload)), ciclo, new Date().toISOString(), sessaoId, runId, runId],
  })
  if (r.rowsAffected === 0) {
    const atual = await obterRunLocal(sessaoId)
    throw new ExecucaoInterrompidaError(`Run ${sessaoId} não pode aguardar autor (estado "${atual?.estado ?? 'ausente'}")`)
  }
}

export async function marcarConcluido(
  sessaoId: string,
  estadoFinal: 'concluido' | 'descartado',
  payload: Record<string, unknown>,
  inngestRunId?: string,
): Promise<void> {
  const banco = await prepararTabelaRuns()
  const runId = inngestRunId ?? null
  const r = await banco.execute({
    sql: `UPDATE plot_runs
          SET estado = ?, reservado_ate = NULL, payload = ?, atualizado_em = ?
          WHERE sessao_id = ?
            AND estado IN ('reservada', 'em_execucao')
            AND (? IS NULL OR inngest_run_id IS NULL OR inngest_run_id = ?)`,
    args: [estadoFinal, JSON.stringify(semErro(payload)), new Date().toISOString(), sessaoId, runId, runId],
  })
  if (r.rowsAffected === 0) {
    const atual = await obterRunLocal(sessaoId)
    throw new ExecucaoInterrompidaError(`Run ${sessaoId} não pode concluir (estado "${atual?.estado ?? 'ausente'}")`)
  }
}

export async function marcarFalhou(sessaoId: string, erroMensagem: string, inngestRunId?: string): Promise<void> {
  const banco = await prepararTabelaRuns()
  const atual = await obterRunLocal(sessaoId)
  if (!atual || (atual.estado !== 'reservada' && atual.estado !== 'em_execucao')) return
  if (inngestRunId !== undefined && atual.estado === 'reservada') return
  if (inngestRunId !== undefined && atual.inngestRunId !== undefined && atual.inngestRunId !== inngestRunId) return
  const payload = { ...(atual.payload ?? {}), erro: erroMensagem }
  const runId = inngestRunId ?? null
  await banco.execute({
    sql: `UPDATE plot_runs
          SET estado = 'falhou', reservado_ate = NULL, payload = ?, atualizado_em = ?
          WHERE sessao_id = ?
            AND estado IN ('reservada', 'em_execucao')
            AND (? IS NULL OR (estado = 'em_execucao' AND (inngest_run_id IS NULL OR inngest_run_id = ?)))`,
    args: [JSON.stringify(payload), new Date().toISOString(), sessaoId, runId, runId],
  })
}

/** Prazo depois do qual uma run interrompida pelo desligamento e ainda não repetida pelo Inngest é dada como perdida. */
export function prazoDeRunOrfaMs(): number {
  const valor = Number(process.env.PLOT_PRAZO_RUN_ORFA_MS)
  return Number.isFinite(valor) && valor > 0 ? valor : 15_000 + 60_000
}

/** Sessões com chamada paga em curso neste processo (para marcar as que o desligamento interrompe). */
export function sessoesComChamadaEmCurso(): string[] {
  return [...controladoresAtivos.keys()]
}

/**
 * Marca no payload as runs cuja chamada paga o desligamento interrompeu (`desligamento.em`). A marca sai quando o
 * Inngest repete o step (limparMarcaDeDesligamento, na entrada de toda chamada paga) e na retomada. Serve para
 * reconhecer a run que o servidor Inngest perdeu: no `inngest-cli start` 1.53.0 com o Redis embutido, reiniciar o
 * servidor perde a fila (conferido em 07/12/2026: `queue_snapshot_chunks` vazia depois de 10 h de livro e depois do
 * SIGTERM; a repetição agendada nunca chegou, e `GET /v1/runs/:id` segue dizendo `Running` sem `ended_at`).
 */
export async function marcarInterrompidasPeloDesligamento(sessaoIds: string[], agora = new Date()): Promise<void> {
  if (sessaoIds.length === 0) return
  const banco = await prepararTabelaRuns()
  for (const sessaoId of sessaoIds) {
    await banco.execute({
      sql: `UPDATE plot_runs SET payload = json_set(COALESCE(payload, '{}'), '$.desligamento', json(?))
            WHERE sessao_id = ? AND estado = 'em_execucao'`,
      args: [JSON.stringify({ em: agora.toISOString() }), sessaoId],
    })
  }
}

export async function limparMarcaDeDesligamento(sessaoId: string): Promise<void> {
  const banco = await prepararTabelaRuns()
  await banco.execute({
    sql: `UPDATE plot_runs SET payload = json_remove(payload, '$.desligamento')
          WHERE sessao_id = ? AND payload IS NOT NULL AND json_extract(payload, '$.desligamento') IS NOT NULL`,
    args: [sessaoId],
  })
}

/**
 * Marca sub-runs que ficaram em `em_execucao` de um processo anterior morto sem desligamento gracioso
 * (ex.: falta de luz ou SIGKILL simultâneo no motor e no Inngest). Chamada na subida do motor antes de conectar
 * ao Inngest: nesse momento nenhuma chamada local está rodando neste processo. Runs em espera de cota futura
 * (`cota_ate > agora`) não são marcadas; as que já têm marca ficam intactas.
 */
export async function marcarOrfasDeArranqueAnterior(agora = new Date()): Promise<number> {
  const banco = await prepararTabelaRuns()
  const iso = agora.toISOString()
  const r = await banco.execute({
    sql: `UPDATE plot_runs
          SET payload = json_set(COALESCE(payload, '{}'), '$.desligamento', json(?)),
              atualizado_em = ?
          WHERE tipo IN ('capitulo', 'revisao-de-ato')
            AND estado = 'em_execucao'
            AND (payload IS NULL OR json_extract(payload, '$.desligamento') IS NULL)
            AND (cota_ate IS NULL OR cota_ate <= ?)`,
    args: [JSON.stringify({ em: iso, origem: 'arranque' }), iso, iso],
  })
  return r.rowsAffected
}

async function lerCotaAte(sessaoId: string): Promise<string | undefined> {
  const banco = await prepararTabelaRuns()
  const r = await banco.execute({ sql: `SELECT cota_ate FROM plot_runs WHERE sessao_id = ?`, args: [sessaoId] })
  const bruto = r.rows[0]?.cota_ate
  return typeof bruto === 'string' && bruto ? bruto : undefined
}

export type RunNoInngest = { status: string; terminada: boolean } | 'inexistente'
export type ConsultorDeRunNoInngest = (inngestRunId: string) => Promise<RunNoInngest | undefined>

/** `GET /v2/runs/:id` do servidor Inngest (o mesmo v2 do cancelamento). 404 = inexistente; erro de rede = não sei. */
export async function consultarRunNoInngest(inngestRunId: string): Promise<RunNoInngest | undefined> {
  try {
    const r = await fetch(`${URL_INNGEST}/v2/runs/${encodeURIComponent(inngestRunId)}`, {
      headers: { ...(INNGEST_SIGNING_KEY ? { authorization: `Bearer ${INNGEST_SIGNING_KEY}` } : {}) },
    })
    if (r.status === 404) return 'inexistente'
    if (!r.ok) return undefined
    const corpo = (await r.json()) as { data?: { status?: unknown; endedAt?: unknown } }
    if (!corpo?.data) return undefined
    return { status: String(corpo.data.status ?? '').toUpperCase(), terminada: Boolean(corpo.data.endedAt) }
  } catch {
    return undefined
  }
}

export type CancelarNoInngest = (inngestRunId: string) => Promise<void>

/**
 * Estado local `em_execucao` com a run do Inngest morta: marca `falhou` (retomável, reaproveita os recibos).
 * Morta é: inexistente (404); `FAILED`/`CANCELLED` com `endedAt` (o `FAILED` sem fim é só o último step com erro, à
 * espera da repetição); ou interrompida pelo desligamento há mais que `prazoDeRunOrfaMs()` sem o Inngest repetir o step
 * (servidor reiniciado perdeu a fila). Nesse último caso a run zumbi é cancelada no Inngest antes. Devolve se mudou algo.
 */
export async function reconciliarRunOrfa(
  sessaoId: string,
  opcoes: { consultar?: ConsultorDeRunNoInngest; cancelar?: CancelarNoInngest; agora?: Date } = {},
): Promise<boolean> {
  const atual = await obterRunLocal(sessaoId)
  if (!atual || atual.estado !== 'em_execucao' || !atual.inngestRunId) return false
  const consultar = opcoes.consultar ?? consultarRunNoInngest
  const noInngest = await consultar(atual.inngestRunId)
  if (!noInngest) return false
  const desligamentoEm = (atual.payload?.desligamento as { em?: unknown } | undefined)?.em
  const cotaAte = atual.aguardandoCota?.ate ?? (await lerCotaAte(sessaoId))
  // inngest-cli 1.53.0 devolve `status: "COMPLETED"` sem `endedAt` quando sofre SIGKILL no meio de um step e perde a fila.
  const concluidaDeFato = noInngest !== 'inexistente' && noInngest.status === 'COMPLETED' && noInngest.terminada
  const agora = opcoes.agora ?? new Date()
  let motivo: string | undefined
  if (noInngest === 'inexistente') {
    motivo = `a run ${atual.inngestRunId} não existe no servidor Inngest`
  } else if ((noInngest.status === 'FAILED' || noInngest.status === 'CANCELLED') && noInngest.terminada) {
    motivo = `a run ${atual.inngestRunId} terminou em ${noInngest.status} no Inngest sem atualizar o motor`
  } else if (
    typeof desligamentoEm === 'string' &&
    !concluidaDeFato &&
    agora.getTime() - Date.parse(desligamentoEm) >= prazoDeRunOrfaMs()
  ) {
    motivo = `o desligamento de ${desligamentoEm} interrompeu a run ${atual.inngestRunId} e o Inngest não repetiu o step (servidor reiniciado perde a fila)`
    if (opcoes.cancelar && noInngest.status !== 'COMPLETED') await opcoes.cancelar(atual.inngestRunId)
  } else if (
    typeof cotaAte === 'string' &&
    !concluidaDeFato &&
    agora.getTime() - Date.parse(cotaAte) >= prazoDeRunOrfaMs()
  ) {
    motivo = `a espera de cota até ${cotaAte} venceu sem o Inngest retomar a run ${atual.inngestRunId}`
    if (opcoes.cancelar && noInngest.status !== 'COMPLETED') await opcoes.cancelar(atual.inngestRunId)
  }
  if (!motivo) return false
  await marcarFalhou(sessaoId, `Run órfã: ${motivo}. Retome para continuar com os recibos já pagos.`, atual.inngestRunId)
  return (await obterRunLocal(sessaoId))?.estado === 'falhou'
}

export type DecisaoRegistrada = {
  sessaoId: string
  livro: string
  capitulo: string
  ciclo: number
  decisao: DecisaoDoAutor['decisao']
  nota?: string
  arquivo?: string
  payloadAnterior?: Record<string, unknown>
}

export type ValidadorDeCopiaAutoral = (ctx: {
  livro: string
  capitulo: string
  arquivo: string
  candidato: string
}) => Promise<void>

/** Valida e registra a decisão do autor, reservando a continuação atomicamente em transação única. */
export async function registrarDecisaoDoAutor(
  livro: string,
  bruta: unknown,
  opcoes?: { validarCopia?: ValidadorDeCopiaAutoral },
): Promise<DecisaoRegistrada> {
  const valida = decisaoDoAutorSchema.safeParse(bruta)
  if (!valida.success) {
    const daNota = valida.error.issues.find((i) => i.path[0] === 'nota' && i.code === 'too_big')
    if (daNota) throw new DecisaoRecusadaError(`${daNota.message} Nada foi alterado; o capítulo continua esperando.`)
    const doArquivo = valida.error.issues.find((i) => i.path[0] === 'arquivo')
    if (doArquivo) throw new DecisaoRecusadaError(`${doArquivo.message} Nada foi alterado; o capítulo continua esperando.`)
    throw new DecisaoRecusadaError(
      'Decisão inválida: use "aceitar", "editar" (com "arquivo"), "nova-rodada" (com nota opcional) ou "descartar". Nada foi alterado; o capítulo continua esperando.',
    )
  }

  await limparReservasExpiradas()
  const banco = await prepararTabelaRuns()
  await prepararTabelaDecisoes()

  const nota = valida.data.decisao === 'nova-rodada' ? valida.data.nota?.trim() || undefined : undefined
  const arquivo = valida.data.decisao === 'editar' ? valida.data.arquivo!.trim() : undefined

  if (arquivo !== undefined && opcoes?.validarCopia) {
    const esperaPrevia = await banco.execute({
      sql: `SELECT ${COLUNAS} FROM plot_runs WHERE livro = ? AND tipo = 'capitulo' AND estado = 'esperando_autor'`,
      args: [livro],
    })
    if (esperaPrevia.rows.length === 0) {
      throw new DecisaoRecusadaError(`O livro ${livro} não tem capítulo esperando o autor.`)
    }
    if (esperaPrevia.rows.length > 1) {
      const ids = esperaPrevia.rows.map((r) => String(r.sessao_id)).join(', ')
      throw new DecisaoRecusadaError(`O livro ${livro} tem mais de um capítulo esperando (runs ${ids}) e esta rota não escolhe entre eles.`)
    }
    const sessaoPrevia = daLinha(esperaPrevia.rows[0]!)
    const capituloPrevio = sessaoPrevia.capitulo ?? String((sessaoPrevia.payload as { capitulo?: string } | undefined)?.capitulo ?? '')
    const candidato = (sessaoPrevia.payload as { carta?: { texto?: unknown } } | undefined)?.carta?.texto
    if (typeof candidato !== 'string') {
      throw new DecisaoRecusadaError('O capítulo em espera não tem texto candidato para editar. Nada foi alterado; o capítulo continua esperando.')
    }
    try {
      await opcoes.validarCopia({ livro, capitulo: capituloPrevio, arquivo, candidato })
    } catch (erro) {
      throw new DecisaoRecusadaError(`${erro instanceof Error ? erro.message : String(erro)} Nada foi alterado; o capítulo continua esperando.`)
    }
  }

  const agora = new Date().toISOString()

  const tx = await banco.transaction('write')
  try {
    const esperando = await tx.execute({
      sql: `SELECT ${COLUNAS} FROM plot_runs WHERE livro = ? AND tipo = 'capitulo' AND estado = 'esperando_autor'`,
      args: [livro],
    })
    if (esperando.rows.length === 0) {
      throw new DecisaoRecusadaError(`O livro ${livro} não tem capítulo esperando o autor.`)
    }
    if (esperando.rows.length > 1) {
      const ids = esperando.rows.map((r) => String(r.sessao_id)).join(', ')
      throw new DecisaoRecusadaError(`O livro ${livro} tem mais de um capítulo esperando (runs ${ids}) e esta rota não escolhe entre eles.`)
    }

    const sessao = daLinha(esperando.rows[0]!)
    const payloadAnterior = sessao.payload
    // A run que espera o autor já devolveu o resultado ao `step.invoke` da esteira, que parou em `esperando_autor`. A
    // continuação nasce da decisão, não do livro: sem `invocadoPorLivro`, ela avisa a esteira ao concluir e o livro
    // retoma sozinho (no beta, o P07 aceito por decisão deixou a esteira parada porque herdava a marca).
    const { invocadoPorLivro: _invocadoPeloLivro, ...semMarcaDoLivro } = (payloadAnterior ?? {}) as Record<string, unknown>
    const novoPayload = { ...semMarcaDoLivro, fase: 'decisao' }

    const upd = await tx.execute({
      sql: `UPDATE plot_runs
            SET estado = 'em_execucao', inngest_run_id = NULL, payload = ?, atualizado_em = ?
            WHERE sessao_id = ? AND estado = 'esperando_autor' AND ciclo = ?`,
      args: [JSON.stringify(novoPayload), agora, sessao.sessaoId, sessao.ciclo],
    })
    if (upd.rowsAffected !== 1) {
      throw new DecisaoRecusadaError(`O capítulo do livro ${livro} não está mais esperando o autor.`)
    }

    await tx.execute({
      sql: `INSERT OR REPLACE INTO plot_decisoes (sessao_id, ciclo, decisao, nota, arquivo, criado_em) VALUES (?, ?, ?, ?, ?, ?)`,
      args: [sessao.sessaoId, sessao.ciclo, valida.data.decisao, nota ?? null, arquivo ?? null, agora],
    })
    await tx.commit()

    return {
      sessaoId: sessao.sessaoId,
      livro: sessao.livro,
      capitulo: sessao.capitulo ?? String((sessao.payload as { capitulo?: string } | undefined)?.capitulo ?? ''),
      ciclo: sessao.ciclo,
      decisao: valida.data.decisao,
      ...(nota === undefined ? {} : { nota }),
      ...(arquivo === undefined ? {} : { arquivo }),
      payloadAnterior,
    }
  } catch (erro) {
    await tx.rollback().catch(() => undefined)
    throw erro
  } finally {
    tx.close()
  }
}

export async function reverterDecisaoPorFalhaDeEnvio(registrada: DecisaoRegistrada): Promise<boolean> {
  const banco = await prepararTabelaRuns()
  await prepararTabelaDecisoes()
  const tx = await banco.transaction('write')
  try {
    const upd = await tx.execute({
      sql: `UPDATE plot_runs
            SET estado = 'esperando_autor', payload = ?, atualizado_em = ?
            WHERE sessao_id = ? AND estado = 'em_execucao' AND ciclo = ?`,
      args: [
        registrada.payloadAnterior === undefined ? null : JSON.stringify(registrada.payloadAnterior),
        new Date().toISOString(),
        registrada.sessaoId,
        registrada.ciclo,
      ],
    })
    if (upd.rowsAffected !== 1) {
      await tx.rollback()
      return false
    }
    await tx.execute({
      sql: `DELETE FROM plot_decisoes WHERE sessao_id = ? AND ciclo = ?`,
      args: [registrada.sessaoId, registrada.ciclo],
    })
    await tx.commit()
    return true
  } catch (erro) {
    await tx.rollback().catch(() => undefined)
    throw erro
  } finally {
    tx.close()
  }
}

/** Portão 409 e reserva atômica para retomar uma run em estado retomável. */
export async function reservarRetomada(sessaoId: string, ttlMs?: number): Promise<RunRegistrada> {
  await limparReservasExpiradas()
  const atual = await obterRunLocal(sessaoId)
  if (!atual) throw new RunNaoEncontradaError(`Run não encontrada: ${sessaoId}.`)
  const retomaveis = atual.tipo === 'livro' ? ESTADOS_RETOMAVEIS_LIVRO : ESTADOS_RETOMAVEIS
  if (!retomaveis.includes(atual.estado)) {
    throw new RetomadaRecusadaError(
      `A run ${sessaoId} está no estado "${atual.estado}" e não pode ser retomada.`,
    )
  }
  const banco = await prepararTabelaRuns()
  const agora = new Date()
  const reservadoAte = new Date(agora.getTime() + (ttlMs ?? ttlDaReservaMs())).toISOString()
  let novoPayload = atual.payload
  let cancelarSubrunEsperandoId: string | undefined
  if (atual.tipo === 'livro' && atual.payload) {
    if (atual.estado === 'esperando_autor') {
      const subId = typeof atual.payload.subrunAtivaId === 'string' ? atual.payload.subrunAtivaId : undefined
      if (subId) {
        const sub = await obterRunLocal(subId)
        if (sub && sub.estado === 'esperando_autor') {
          if (sub.tipo === 'capitulo') {
            throw new RetomadaRecusadaError(
              `O livro ${atual.livro} aguarda decisão do autor no capítulo ${sub.capitulo ?? sub.sessaoId}. Use POST /plot/decidir antes de retomar.`,
            )
          }
          cancelarSubrunEsperandoId = sub.sessaoId
        }
      }
      const {
        pausaSolicitada: _p,
        erro: _e,
        espera: _esp,
        subrunAtivaId: _sId,
        subrunTipo: _sT,
        subrunAlvo: _sA,
        ...resto
      } = atual.payload
      novoPayload = resto
    } else {
      const { pausaSolicitada: _p, erro: _e, ...resto } = atual.payload
      novoPayload = resto
    }
  }
  if (novoPayload && 'desligamento' in novoPayload) {
    const { desligamento: _d, ...semMarca } = novoPayload
    novoPayload = semMarca
  }
  const estadosSql = retomaveis.map(() => '?').join(', ')
  const livroSessaoId = typeof atual.payload?.livroSessaoId === 'string' ? atual.payload.livroSessaoId : undefined
  const clausulaConflito =
    atual.tipo === 'livro'
      ? `NOT EXISTS (
           SELECT 1 FROM plot_runs AS sub
           WHERE sub.livro = ?
             AND sub.tipo IN ('capitulo', 'revisao-de-ato')
             AND sub.estado IN ('reservada', 'em_execucao', 'esperando_autor')
             AND (? IS NULL OR sub.sessao_id != ?)
         )`
      : `NOT EXISTS (
           SELECT 1 FROM plot_runs AS liv
           WHERE liv.livro = ?
             AND liv.tipo = 'livro'
             AND liv.estado IN ('reservada', 'em_execucao', 'esperando_autor', 'pausado')
             AND (? IS NULL OR liv.sessao_id != ?)
         )`
  const argsConflito =
    atual.tipo === 'livro'
      ? [atual.livro, cancelarSubrunEsperandoId ?? null, cancelarSubrunEsperandoId ?? null]
      : [atual.livro, livroSessaoId ?? null, livroSessaoId ?? null]

  try {
    const r = await banco.execute({
      sql: `UPDATE plot_runs
            SET estado = 'reservada',
                reservado_ate = ?,
                inngest_run_id = NULL,
                inngest_event_id = NULL,
                payload = ?,
                atualizado_em = ?
            WHERE sessao_id = ?
              AND estado IN (${estadosSql})
              AND ${clausulaConflito}`,
      args: [
        reservadoAte,
        novoPayload === undefined ? null : JSON.stringify(novoPayload),
        agora.toISOString(),
        sessaoId,
        ...retomaveis,
        ...argsConflito,
      ],
    })
    if (r.rowsAffected === 0) {
      if (atual.tipo === 'livro') {
        const sub = await banco.execute({
          sql: `SELECT ${COLUNAS} FROM plot_runs
                WHERE livro = ?
                  AND tipo IN ('capitulo', 'revisao-de-ato')
                  AND estado IN ('reservada', 'em_execucao', 'esperando_autor')
                  AND (? IS NULL OR sessao_id != ?)
                LIMIT 1`,
          args: [atual.livro, cancelarSubrunEsperandoId ?? null, cancelarSubrunEsperandoId ?? null],
        })
        if (sub.rows[0]) {
          const subAtiva = daLinha(sub.rows[0])
          throw new ConflitoDeLivroError(
            `O livro ${atual.livro} já tem ${artigoParaTipo(subAtiva.tipo)} ativo (run ${subAtiva.sessaoId}, ${subAtiva.estado}). Conclua ou cancele antes de retomar a esteira ${sessaoId}.`,
            subAtiva,
          )
        }
      } else {
        const ativaLivro = await buscarAtiva(atual.livro, 'livro')
        if (ativaLivro && (!livroSessaoId || ativaLivro.sessaoId !== livroSessaoId)) {
          throw new ConflitoDeLivroError(
            `O livro ${atual.livro} tem uma esteira de livro ativa (run ${ativaLivro.sessaoId}, ${ativaLivro.estado}). Cancele ou conclua a esteira antes de retomar a run ${sessaoId}.`,
            ativaLivro,
          )
        }
      }
      throw new RetomadaRecusadaError(`A run ${sessaoId} mudou de estado e não pôde ser retomada.`)
    }
    if (cancelarSubrunEsperandoId) {
      await banco.execute({
        sql: `UPDATE plot_runs SET estado = 'cancelado', reservado_ate = NULL, atualizado_em = ?
              WHERE sessao_id = ? AND estado = 'esperando_autor'`,
        args: [agora.toISOString(), cancelarSubrunEsperandoId],
      })
    }
  } catch (erro) {
    if (ehConflitoUnico(erro)) {
      const ativa = await buscarAtiva(atual.livro, atual.tipo)
      const artigoNome = artigoParaTipo(atual.tipo)
      throw new ConflitoDeLivroError(
        `O livro ${atual.livro} já tem ${artigoNome} em andamento (run ${ativa?.sessaoId ?? 'ativa'}, ${ativa?.estado ?? 'em andamento'}). Termine ou cancele essa antes de retomar a run ${sessaoId}; nada foi alterado.`,
        ativa,
      )
    }
    throw erro
  }
  const atualizada = await obterRunLocal(sessaoId)
  if (!atualizada) throw new Error(`Run não encontrada após reserva de retomada: ${sessaoId}`)
  return atualizada
}

export async function reverterRetomadaPorFalhaDeEnvio(sessaoId: string, estadoAnterior: EstadoDeRun = 'falhou'): Promise<void> {
  const banco = await prepararTabelaRuns()
  await banco.execute({
    sql: `UPDATE plot_runs SET estado = ?, reservado_ate = NULL, atualizado_em = ? WHERE sessao_id = ? AND estado = 'reservada'`,
    args: [estadoAnterior, new Date().toISOString(), sessaoId],
  })
}

export async function cancelarRunLocal(sessaoId: string): Promise<{
  sessaoId: string
  estadoAnterior: EstadoDeRun
  inngestRunId?: string
  tipo: TipoDeRun
  livro: string
  subrunAtivaId?: string
}> {
  await limparReservasExpiradas()
  const banco = await prepararTabelaRuns()
  await prepararTabelaDecisoes()
  const agora = new Date().toISOString()
  let atual: RunRegistrada
  const tx = await banco.transaction('write')
  try {
    const sel = await tx.execute({ sql: `SELECT ${COLUNAS} FROM plot_runs WHERE sessao_id = ?`, args: [sessaoId] })
    if (!sel.rows[0]) throw new RunNaoEncontradaError(`Run não encontrada: ${sessaoId}.`)
    atual = daLinha(sel.rows[0])
    const estadosCancelaveis = estadosAtivosPara(atual.tipo)
    if (!estadosCancelaveis.includes(atual.estado)) {
      throw new CancelamentoRecusadoError(`A run ${sessaoId} já está encerrada (estado "${atual.estado}") e não pode ser cancelada.`)
    }

    const placeholders = estadosCancelaveis.map(() => '?').join(', ')
    const emDecisao = atual.payload?.fase === 'decisao'
    if (emDecisao) {
      const payloadRestaurado = { ...(atual.payload ?? {}), fase: 'esperando_autor' }
      const r = await tx.execute({
        sql: `UPDATE plot_runs
              SET estado = 'cancelado', reservado_ate = NULL, payload = ?, atualizado_em = ?
              WHERE sessao_id = ? AND estado IN (${placeholders}) AND ciclo = ?`,
        args: [JSON.stringify(payloadRestaurado), agora, sessaoId, ...estadosCancelaveis, atual.ciclo],
      })
      if (r.rowsAffected === 0) {
        throw new CancelamentoRecusadoError(`A run ${sessaoId} já foi encerrada antes do cancelamento.`)
      }
      await tx.execute({
        sql: `DELETE FROM plot_decisoes WHERE sessao_id = ? AND ciclo = ?`,
        args: [sessaoId, atual.ciclo],
      })
    } else {
      const r = await tx.execute({
        sql: `UPDATE plot_runs
              SET estado = 'cancelado', reservado_ate = NULL, atualizado_em = ?
              WHERE sessao_id = ? AND estado IN (${placeholders})`,
        args: [agora, sessaoId, ...estadosCancelaveis],
      })
      if (r.rowsAffected === 0) {
        throw new CancelamentoRecusadoError(`A run ${sessaoId} já foi encerrada antes do cancelamento.`)
      }
    }
    await tx.commit()
  } catch (erro) {
    await tx.rollback().catch(() => undefined)
    throw erro
  } finally {
    tx.close()
  }
  abortarExecucaoLocal(sessaoId, `Run ${sessaoId} cancelada`)
  const subrunAtivaId = typeof atual.payload?.subrunAtivaId === 'string' ? atual.payload.subrunAtivaId : undefined
  return {
    sessaoId: atual.sessaoId,
    estadoAnterior: atual.estado,
    inngestRunId: atual.inngestRunId,
    tipo: atual.tipo,
    livro: atual.livro,
    ...(subrunAtivaId ? { subrunAtivaId } : {}),
  }
}
