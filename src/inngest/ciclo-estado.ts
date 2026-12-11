// Estado local das sessões em `plot_runs`. O Inngest entrega os steps, mas o
// SQLite do motor é a autoridade do progresso, da espera do autor e da retomada.
import { clienteDoBanco } from '../banco'

export type EstadoCiclo = {
  sessaoId: string
  livro: string
  ciclo: number
  alvo: number
  teto: number
  estado: string
  payload?: unknown
  runId?: string
}

const TABELA = 'plot_runs'

export async function prepararTabelaRuns(): Promise<ReturnType<typeof clienteDoBanco>> {
  const banco = clienteDoBanco()
  await banco.execute(
    `CREATE TABLE IF NOT EXISTS ${TABELA} (
      sessao_id TEXT PRIMARY KEY,
      tipo TEXT NOT NULL DEFAULT 'sonda',
      livro TEXT NOT NULL,
      capitulo TEXT,
      ciclo INTEGER NOT NULL,
      alvo INTEGER NOT NULL,
      teto INTEGER NOT NULL,
      estado TEXT NOT NULL DEFAULT 'nova',
      payload TEXT,
      inngest_run_id TEXT,
      inngest_event_id TEXT,
      reservado_ate TEXT,
      criado_em TEXT NOT NULL,
      atualizado_em TEXT NOT NULL
    )`,
  )
  const colunas = await banco.execute(`PRAGMA table_info(${TABELA})`)
  const nomes = new Set(colunas.rows.map((c) => String(c.name)))
  if (!nomes.has('tipo')) await banco.execute(`ALTER TABLE ${TABELA} ADD COLUMN tipo TEXT NOT NULL DEFAULT 'sonda'`)
  if (!nomes.has('capitulo')) await banco.execute(`ALTER TABLE ${TABELA} ADD COLUMN capitulo TEXT`)
  if (!nomes.has('inngest_event_id')) await banco.execute(`ALTER TABLE ${TABELA} ADD COLUMN inngest_event_id TEXT`)
  if (!nomes.has('reservado_ate')) await banco.execute(`ALTER TABLE ${TABELA} ADD COLUMN reservado_ate TEXT`)
  // Espera de cota (429) em curso: até quando e de qual CLI (inngest/espera-de-cota.ts). Só leitura para o painel.
  if (!nomes.has('cota_ate')) await banco.execute(`ALTER TABLE ${TABELA} ADD COLUMN cota_ate TEXT`)
  if (!nomes.has('cota_info')) await banco.execute(`ALTER TABLE ${TABELA} ADD COLUMN cota_info TEXT`)
  await banco.execute(
    `CREATE UNIQUE INDEX IF NOT EXISTS idx_plot_runs_ativo
     ON ${TABELA} (livro, tipo)
     WHERE tipo IN ('capitulo', 'revisao-de-ato') AND estado IN ('reservada', 'em_execucao', 'esperando_autor')`,
  )
  await banco.execute(
    `CREATE UNIQUE INDEX IF NOT EXISTS idx_plot_runs_livro_ativo
     ON ${TABELA} (livro)
     WHERE tipo = 'livro' AND estado IN ('reservada', 'em_execucao', 'esperando_autor', 'pausado')`,
  )
  return banco
}

const COLUNAS = 'livro, ciclo, alvo, teto, estado, payload, inngest_run_id'

function doResultado(sessaoId: string, linha: Record<string, unknown>): EstadoCiclo {
  return {
    sessaoId,
    livro: String(linha.livro),
    ciclo: Number(linha.ciclo),
    alvo: Number(linha.alvo),
    teto: Number(linha.teto),
    estado: String(linha.estado),
    ...(linha.payload === null || linha.payload === undefined ? {} : { payload: JSON.parse(String(linha.payload)) as unknown }),
    ...(linha.inngest_run_id === null ? {} : { runId: String(linha.inngest_run_id) }),
  }
}

export async function lerCiclo(sessaoId: string): Promise<EstadoCiclo | undefined> {
  const banco = await prepararTabelaRuns()
  const r = await banco.execute({ sql: `SELECT ${COLUNAS} FROM ${TABELA} WHERE sessao_id = ?`, args: [sessaoId] })
  const linha = r.rows[0]
  return linha ? doResultado(sessaoId, linha) : undefined
}

/** Cria a sessão uma vez; em chamadas seguintes devolve o estado já gravado. */
export async function registrarSessao(
  sessaoId: string,
  livro: string,
  estado = 'nova',
  payload?: unknown,
  runId?: string,
): Promise<EstadoCiclo> {
  const banco = await prepararTabelaRuns()
  const agora = new Date().toISOString()
  await banco.execute({
    sql: `INSERT OR IGNORE INTO ${TABELA} (sessao_id, livro, ciclo, alvo, teto, estado, payload, inngest_run_id, criado_em, atualizado_em)
          VALUES (?, ?, 0, 0, 0, ?, ?, ?, ?, ?)`,
    args: [sessaoId, livro, estado, payload === undefined ? null : JSON.stringify(payload), runId ?? null, agora, agora],
  })
  const sessao = await lerCiclo(sessaoId)
  if (!sessao) throw new Error(`sessão não registrada: ${sessaoId}`)
  if (sessao.livro !== livro) throw new Error(`sessão ${sessaoId} pertence ao livro ${sessao.livro}, não ${livro}`)
  return sessao
}

/** Grava o estado da sessão (autoridade para retomada e continuação). */
export async function atualizarEstado(
  sessaoId: string,
  estado: string,
  payload?: unknown,
  runId?: string,
): Promise<EstadoCiclo> {
  const banco = await prepararTabelaRuns()
  await banco.execute({
    sql: `UPDATE ${TABELA} SET estado = ?, payload = ?, inngest_run_id = COALESCE(?, inngest_run_id), atualizado_em = ? WHERE sessao_id = ?`,
    args: [estado, payload === undefined ? null : JSON.stringify(payload), runId ?? null, new Date().toISOString(), sessaoId],
  })
  const sessao = await lerCiclo(sessaoId)
  if (!sessao) throw new Error(`sessão não encontrada: ${sessaoId}`)
  return sessao
}

/**
 * Cria a sessão na primeira run ou lê o estado existente na continuação.
 * `alvo`/`teto` só chegam no evento inicial; a continuação relê a configuração.
 */
export async function iniciarOuObterCiclo(
  sessaoId: string,
  livro: string,
  runId?: string,
  alvo?: number,
  teto?: number,
): Promise<EstadoCiclo> {
  const existente = await lerCiclo(sessaoId)
  if (existente) {
    if (existente.livro !== livro) throw new Error(`sessão ${sessaoId} pertence ao livro ${existente.livro}, não ${livro}`)
    return runId ? atualizarEstado(sessaoId, existente.estado, existente.payload, runId) : existente
  }
  if (alvo === undefined || teto === undefined) throw new Error(`sessão ${sessaoId} sem configuração inicial de ciclos`)
  const banco = await prepararTabelaRuns()
  const agora = new Date().toISOString()
  await banco.execute({
    sql: `INSERT INTO ${TABELA} (sessao_id, livro, ciclo, alvo, teto, estado, inngest_run_id, criado_em, atualizado_em)
          VALUES (?, ?, 0, ?, ?, 'em_execucao', ?, ?, ?)`,
    args: [sessaoId, livro, alvo, teto, runId ?? null, agora, agora],
  })
  const criado = await lerCiclo(sessaoId)
  if (!criado) throw new Error(`estado de ciclo não criado: ${sessaoId}`)
  return criado
}

/**
 * Avança uma vez. Em replay, a transição pode já ter sido aplicada: devolve o
 * estado atual quando o ciclo já é `cicloEsperado + 1`, sem incrementar de novo.
 */
export async function avancarCiclo(sessaoId: string, cicloEsperado: number): Promise<EstadoCiclo> {
  const banco = await prepararTabelaRuns()
  const agora = new Date().toISOString()
  const r = await banco.execute({
    sql: `UPDATE ${TABELA} SET ciclo = ciclo + 1, atualizado_em = ? WHERE sessao_id = ? AND ciclo = ?`,
    args: [agora, sessaoId, cicloEsperado],
  })
  const estado = await lerCiclo(sessaoId)
  if (!estado) throw new Error(`ciclo não encontrado para avançar: ${sessaoId}`)
  if (r.rowsAffected === 1) return estado
  if (estado.ciclo === cicloEsperado + 1) return estado
  throw new Error(`transição de ciclo divergente: ${sessaoId} ${cicloEsperado} -> ${estado.ciclo}`)
}