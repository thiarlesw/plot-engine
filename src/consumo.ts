// Consumo de um livro: soma o que cada recibo de `plot_recibos` guardou na coluna `consumo` (recibo.ts), por capítulo e por
// papel. O recibo só tem o `run`; o livro e o capítulo vêm de `plot_runs` (sessao_id = run). Run de revisão de ato não
// tem capítulo e cai em `sem-capitulo`. Recibo sem consumo (anterior à coluna, ou CLI que não informou) conta em `chamadasSemConsumo`.
import { prepararTabelaRuns } from './inngest/ciclo-estado'
import { prepararTabela as prepararTabelaDeRecibos } from './recibo'

export type Totais = {
  chamadas: number
  chamadasSemConsumo: number
  inputTokens: number
  cacheCriado: number
  cacheLido: number
  outputTokens: number
  custoUsd: number
}

export type ConsumoDoLivro = {
  livro: string
  porCapitulo: Record<string, Totais>
  porPapel: Record<string, Totais>
  total: Totais
}

const vazio = (): Totais => ({ chamadas: 0, chamadasSemConsumo: 0, inputTokens: 0, cacheCriado: 0, cacheLido: 0, outputTokens: 0, custoUsd: 0 })

function somar(alvo: Totais, consumo: Record<string, unknown> | undefined): void {
  alvo.chamadas++
  if (!consumo) {
    alvo.chamadasSemConsumo++
    return
  }
  const n = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : 0)
  alvo.inputTokens += n(consumo.input_tokens)
  alvo.cacheCriado += n(consumo.cache_creation_input_tokens)
  alvo.cacheLido += n(consumo.cache_read_input_tokens)
  alvo.outputTokens += n(consumo.output_tokens)
  alvo.custoUsd += n(consumo.total_cost_usd)
}

function lerConsumo(bruto: unknown): Record<string, unknown> | undefined {
  if (typeof bruto !== 'string') return undefined
  try {
    const v: unknown = JSON.parse(bruto)
    return v !== null && typeof v === 'object' ? (v as Record<string, unknown>) : undefined
  } catch {
    return undefined
  }
}

export async function consumoDoLivro(livro: string): Promise<ConsumoDoLivro> {
  await prepararTabelaRuns()
  const banco = await prepararTabelaDeRecibos()
  const r = await banco.execute({
    sql: `SELECT r.papel AS papel, p.capitulo AS capitulo, r.consumo AS consumo
          FROM plot_recibos r JOIN plot_runs p ON p.sessao_id = r.run
          WHERE p.livro = ?`,
    args: [livro],
  })
  const resultado: ConsumoDoLivro = { livro, porCapitulo: {}, porPapel: {}, total: vazio() }
  for (const linha of r.rows) {
    const consumo = lerConsumo(linha.consumo)
    const capitulo = linha.capitulo === null || linha.capitulo === undefined ? 'sem-capitulo' : String(linha.capitulo)
    const papel = String(linha.papel)
    somar((resultado.porCapitulo[capitulo] ??= vazio()), consumo)
    somar((resultado.porPapel[papel] ??= vazio()), consumo)
    somar(resultado.total, consumo)
  }
  return resultado
}
