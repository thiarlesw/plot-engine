// Chamada paga uma vez só: um recibo por chamada de modelo, neste arquivo e em nenhum outro.
//
// Por quê: "A restarted run runs the interrupted step again, even if that step finished before the
// process stopped but its result wasn't saved ... Make steps with side effects idempotent".
// A chave é o hash de (run, step, efeito, rodada, papel, prompt), com o efeito nomeado, por exemplo
// `revisar:tentativa-1` ou `auditar:reenvio`. Num laço, a iteração atual (`rodada`) entra na chave.
import { createHash } from 'node:crypto'
import { clienteDoBanco } from './banco'

// Onde ficam: a tabela `plot_recibos` no mesmo banco libSQL do motor (banco.ts), e não arquivos soltos. O banco do
// andamento e os recibos do que ele já pagou ficam juntos: apagar um sem o outro deixaria a run apontando para recibos
// que não existem, ou recibos de runs que não existem mais.
// Atomicidade: um `INSERT` é uma instrução só, que o SQLite grava inteira ou não grava; substitui o `rename` do arquivo.

export type PedidoPago = {
  /** `runId` do workflow de nível superior (num workflow aninhado o `runId` muda na recuperação). */
  run: string
  step: string
  /** Nome do efeito dentro do step: `escrever`, `auditar`, `auditar:reenvio`, `revisar:tentativa-1`, ... */
  efeito: string
  rodada: number
  papel: string
  prompt: string
}

/**
 * `valido` diz se a resposta passou na validação do chamador (schema e conferências). Só o recibo válido é reaproveitado:
 * a resposta inválida fica guardada para consulta, mas não impede pedir de novo (auditoria cega 3, D3).
 */
export type Recibo = { chave: string; efeito: string; papel: string; texto: string; objeto?: unknown; valido: boolean; consumo?: unknown }

export function chaveDoRecibo(pedido: PedidoPago): string {
  return createHash('sha256')
    .update(JSON.stringify([pedido.run, pedido.step, pedido.efeito, pedido.rodada, pedido.papel, pedido.prompt]))
    .digest('hex')
}

const TABELA = 'plot_recibos'

export async function prepararTabela(): Promise<ReturnType<typeof clienteDoBanco>> {
  const banco = clienteDoBanco()
  await banco.execute(
    `CREATE TABLE IF NOT EXISTS ${TABELA} (chave TEXT PRIMARY KEY, run TEXT NOT NULL, step TEXT NOT NULL, efeito TEXT NOT NULL, rodada INTEGER NOT NULL, papel TEXT NOT NULL, texto TEXT NOT NULL, objeto TEXT, criado_em TEXT NOT NULL, valido INTEGER NOT NULL DEFAULT 1, consumo TEXT)`,
  )
  // Banco criado antes da coluna `valido`: o recibo antigo não dizia se a resposta valeu, e continua valendo (DEFAULT 1).
  const colunas = await banco.execute(`PRAGMA table_info(${TABELA})`)
  if (!colunas.rows.some((c) => c.name === 'valido')) await banco.execute(`ALTER TABLE ${TABELA} ADD COLUMN valido INTEGER NOT NULL DEFAULT 1`)
  // Banco criado antes da coluna `consumo`: o recibo antigo fica com NULL (consumo desconhecido). A coluna guarda o JSON do
  // consumo real da CLI (tokens de entrada, cache criado e lido, saída, custo e modelo); NULL quando a CLI não informou.
  if (!colunas.rows.some((c) => c.name === 'consumo')) {
    // Duas chamadas simultâneas podem passar pela conferência acima; a que perde a corrida recebe "duplicate column" e segue.
    await banco.execute(`ALTER TABLE ${TABELA} ADD COLUMN consumo TEXT`).catch((erro: unknown) => {
      if (!/duplicate column/i.test(String(erro instanceof Error ? erro.message : erro))) throw erro
    })
  }
  return banco
}

/** O recibo do pedido, válido ou não (a resposta inválida fica na linha da chave até outra ser paga no lugar dela). */
export async function procurarRecibo(pedido: PedidoPago): Promise<Recibo | undefined> {
  const banco = await prepararTabela()
  const r = await banco.execute({ sql: `SELECT chave, efeito, papel, texto, objeto, valido FROM ${TABELA} WHERE chave = ?`, args: [chaveDoRecibo(pedido)] })
  const linha = r.rows[0]
  if (!linha) return undefined
  return {
    chave: String(linha.chave),
    efeito: String(linha.efeito),
    papel: String(linha.papel),
    texto: String(linha.texto),
    valido: Number(linha.valido) === 1,
    ...(linha.objeto === null || linha.objeto === undefined ? {} : { objeto: JSON.parse(String(linha.objeto)) as unknown }),
  }
}

/**
 * Grava o recibo novo. Se a chave ainda tem uma resposta inválida, ela sai do caminho primeiro, no mesmo lote (uma
 * transação: `batch` de escrita): a linha ganha o sufixo `#invalido-<rowid>` e continua na tabela para consulta.
 */
async function gravar(pedido: PedidoPago, recibo: Recibo): Promise<void> {
  const banco = await prepararTabela()
  await banco.batch(
    [
      { sql: `UPDATE ${TABELA} SET chave = chave || '#invalido-' || rowid WHERE chave = ? AND valido = 0`, args: [recibo.chave] },
      {
        sql: `INSERT OR REPLACE INTO ${TABELA} (chave, run, step, efeito, rodada, papel, texto, objeto, criado_em, valido, consumo) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?)`,
        args: [recibo.chave, pedido.run, pedido.step, pedido.efeito, pedido.rodada, pedido.papel, recibo.texto, recibo.objeto === undefined ? null : JSON.stringify(recibo.objeto), new Date().toISOString(), recibo.consumo === undefined || recibo.consumo === null ? null : JSON.stringify(recibo.consumo)],
      },
    ],
    'write',
  )
}

/** Marca a resposta paga como inválida: ela fica guardada, mas deixa de ser reaproveitada. */
export async function invalidarRecibo(chave: string): Promise<void> {
  const banco = await prepararTabela()
  await banco.execute({ sql: `UPDATE ${TABELA} SET valido = 0 WHERE chave = ?`, args: [chave] })
}

/**
 * Procura o recibo válido; se existe, devolve sem chamar o modelo. Senão (não há recibo, ou só há resposta inválida)
 * chama, grava o recibo e devolve. `chamar` devolve o que vale guardar: o texto bruto da resposta e, se houve saída
 * estruturada, o objeto extraído dela. O recibo é gravado antes de qualquer validação do chamador, como
 * válido: o que foi pago nunca se perde, e a retomada depois de uma queda entre o pagamento e a validação valida de novo.
 * O chamador que recusa a resposta a marca com `invalidarRecibo(chave)`.
 */
export async function pagarUmaVez(
  pedido: PedidoPago,
  chamar: () => Promise<{ texto: string; objeto?: unknown; consumo?: unknown }>,
): Promise<{ texto: string; objeto?: unknown; doRecibo: boolean; chave: string }> {
  const chave = chaveDoRecibo(pedido)
  const existente = await procurarRecibo(pedido)
  if (existente?.valido) return { texto: existente.texto, objeto: existente.objeto, doRecibo: true, chave }
  const resposta = await chamar()
  await gravar(pedido, { chave, efeito: pedido.efeito, papel: pedido.papel, texto: resposta.texto, objeto: resposta.objeto, valido: true, consumo: resposta.consumo })
  const { consumo: _consumo, ...devolvida } = resposta
  return { ...devolvida, doRecibo: false, chave }
}
