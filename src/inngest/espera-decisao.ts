// Registro de decisões do autor na tabela `plot_decisoes` (Decisão B: o SQLite do motor é a autoridade).
import { clienteDoBanco } from '../banco'

export type DecisaoDoAutor = {
  sessaoId: string
  ciclo: number
  decisao: 'aceitar' | 'nova-rodada' | 'descartar' | 'editar'
  nota?: string
  arquivo?: string
  criadoEm: string
}

const TABELA = 'plot_decisoes'

export async function prepararTabelaDecisoes(): Promise<ReturnType<typeof clienteDoBanco>> {
  const banco = clienteDoBanco()
  await banco.execute(
    `CREATE TABLE IF NOT EXISTS ${TABELA} (sessao_id TEXT NOT NULL, ciclo INTEGER NOT NULL, decisao TEXT NOT NULL, nota TEXT, arquivo TEXT, criado_em TEXT NOT NULL, PRIMARY KEY (sessao_id, ciclo))`,
  )
  const colunas = await banco.execute(`PRAGMA table_info(${TABELA})`)
  const nomes = new Set(colunas.rows.map((c) => String(c.name)))
  if (!nomes.has('arquivo')) await banco.execute(`ALTER TABLE ${TABELA} ADD COLUMN arquivo TEXT`)
  return banco
}

/** Grava a decisão do autor para uma sessão e ciclo em `plot_decisoes`. */
export async function registrarDecisao(
  sessaoId: string,
  ciclo: number,
  decisao: DecisaoDoAutor['decisao'],
  nota?: string,
  arquivo?: string,
): Promise<DecisaoDoAutor> {
  const banco = await prepararTabelaDecisoes()
  const criadoEm = new Date().toISOString()
  await banco.execute({
    sql: `INSERT INTO ${TABELA} (sessao_id, ciclo, decisao, nota, arquivo, criado_em) VALUES (?, ?, ?, ?, ?, ?)`,
    args: [sessaoId, ciclo, decisao, nota ?? null, arquivo ?? null, criadoEm],
  })
  return {
    sessaoId,
    ciclo,
    decisao,
    ...(nota === undefined ? {} : { nota }),
    ...(arquivo === undefined ? {} : { arquivo }),
    criadoEm,
  }
}

export async function lerDecisao(sessaoId: string, ciclo: number): Promise<DecisaoDoAutor | undefined> {
  const banco = await prepararTabelaDecisoes()
  const r = await banco.execute({
    sql: `SELECT sessao_id, ciclo, decisao, nota, arquivo, criado_em FROM ${TABELA} WHERE sessao_id = ? AND ciclo = ?`,
    args: [sessaoId, ciclo],
  })
  const linha = r.rows[0]
  if (!linha) return undefined
  return {
    sessaoId: String(linha.sessao_id),
    ciclo: Number(linha.ciclo),
    decisao: String(linha.decisao) as DecisaoDoAutor['decisao'],
    ...(linha.nota === null ? {} : { nota: String(linha.nota) }),
    ...(linha.arquivo === null || linha.arquivo === undefined ? {} : { arquivo: String(linha.arquivo) }),
    criadoEm: String(linha.criado_em),
  }
}
