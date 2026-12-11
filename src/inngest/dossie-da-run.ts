// Dossiê e continuidade aceita de cada run de capítulo, fora do estado do Inngest. O dossiê do P02 do livro real tem 121 KB
// e cresce com o livro (continuidade, páginas, ecos); devolvido em cada step.run do capítulo, ele somava no estado da run,
// que o Inngest limita a 32 MiB (docs/durable-execution/limits: "Keep large data outside run state"). Achado 5a da
// auditoria contra o Bun (06/12/2026). O step que monta o dossiê o grava aqui uma vez, e os steps devolvem só o resto.
import { clienteDoBanco } from '../banco'
import type { CapituloAceito } from '../livro/continuidade'

const TABELA = 'plot_dossies'

export type DossieDaRun = { dossie: string; aceitos: CapituloAceito[] }

async function prepararTabela() {
  const banco = clienteDoBanco()
  await banco.execute(
    `CREATE TABLE IF NOT EXISTS ${TABELA} (sessao_id TEXT PRIMARY KEY, dossie TEXT NOT NULL, aceitos TEXT NOT NULL, criado_em TEXT NOT NULL)`,
  )
  return banco
}

/** Grava (ou troca) o dossiê da sessão. Repetível: o step que monta o dossiê pode rodar de novo sem duplicar. */
export async function gravarDossieDaRun(sessaoId: string, dados: DossieDaRun): Promise<void> {
  const banco = await prepararTabela()
  await banco.execute({
    sql: `INSERT OR REPLACE INTO ${TABELA} (sessao_id, dossie, aceitos, criado_em) VALUES (?, ?, ?, ?)`,
    args: [sessaoId, dados.dossie, JSON.stringify(dados.aceitos), new Date().toISOString()],
  })
}

export async function lerDossieDaRun(sessaoId: string): Promise<DossieDaRun | undefined> {
  const banco = await prepararTabela()
  const r = await banco.execute({ sql: `SELECT dossie, aceitos FROM ${TABELA} WHERE sessao_id = ?`, args: [sessaoId] })
  const linha = r.rows[0]
  if (!linha) return undefined
  return { dossie: String(linha.dossie), aceitos: JSON.parse(String(linha.aceitos)) as CapituloAceito[] }
}
