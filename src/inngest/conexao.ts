// Conexão permanente da app ao servidor Inngest local pelo `connect` (WebSocket de saída ao gateway 8289), no lugar do
// `serve` HTTP em /api/inngest + `PUT` de sincronização (REVISAO-INNGEST.md, item 2).
//
// Por quê: os steps do motor duram de 1 a 45 min, e com `serve` cada step é uma request HTTP do servidor Inngest à app,
// cujo timeout no self-hosted não é documentado. Com `connect`, "Step execution is not bound by platform http
// timeouts" e o worker "syncs itself when it connects" (deploying-functions/connect). Conferido no que está instalado:
// `inngest/connect` é exportado fora de `experimental` no SDK 4.27.0, e o `inngest-cli start` 1.53.0 abre o gateway em
// 8289 (`--connect-gateway-port`, padrão 8289). Sonda isolada em 07/12/2026 (portas 18288/18289, CLI start com chave):
// step de 75 s + `step.sleep` concluíram; worker morto por SIGKILL no meio do step deixa a run em Failed
// (`connect_worker_stopped_responding`) em ~2 min, como a queda no `serve`, e a retomada do motor continua valendo.
import { connect } from 'inngest/connect'
import { URL_GATEWAY_CONNECT } from './cliente'
import { funcoes, inngest } from './funcoes'

export const TENTATIVAS_CONEXAO_PADRAO = 120
export const ATRASO_CONEXAO_PADRAO_MS = 500

type Conexao = { state: string; close: () => Promise<void> }
export type Conectar = () => Promise<Conexao>

let conexao: Conexao | undefined

const conectarDePadrao: Conectar = () =>
  connect({
    apps: [{ client: inngest, functions: [...funcoes] }],
    gatewayUrl: URL_GATEWAY_CONNECT,
    // O encerramento é do motor (main.ts): aborta as CLIs, espera os filhos e só então fecha a conexão.
    handleShutdownSignals: [],
  }) as unknown as Promise<Conexao>

/**
 * Liga a app ao Inngest, tentando de novo enquanto o servidor local não abre (o serviço pode subir depois da app).
 * Não derruba o servidor HTTP se falhar: registra o erro e devolve `false`.
 */
export async function ligarAoInngest(opcoes?: { conectar?: Conectar; atrasoMs?: number; tentativas?: number }): Promise<boolean> {
  const conectar = opcoes?.conectar ?? conectarDePadrao
  const atrasoMs = opcoes?.atrasoMs ?? ATRASO_CONEXAO_PADRAO_MS
  const tentativas = opcoes?.tentativas ?? TENTATIVAS_CONEXAO_PADRAO
  let ultimoErro = 'sem detalhe'
  for (let tentativa = 0; tentativa < tentativas; tentativa++) {
    try {
      conexao = await conectar()
      console.log(JSON.stringify({ evento: 'inngest-conectado', gateway: URL_GATEWAY_CONNECT }))
      return true
    } catch (erro) {
      ultimoErro = erro instanceof Error ? erro.message : String(erro)
    }
    if (atrasoMs > 0) await new Promise((r) => setTimeout(r, atrasoMs))
  }
  console.error(
    JSON.stringify({
      evento: 'inngest-conexao-falhou',
      tentativas,
      mensagem: `Não foi possível ligar a app ao servidor Inngest (connect em ${URL_GATEWAY_CONNECT}) após ${tentativas} tentativas.`,
      detalhe: ultimoErro,
    }),
  )
  return false
}

/** `ACTIVE`, `CONNECTING`, `RECONNECTING`, `CLOSING`, `CLOSED` (do SDK), ou `DESCONECTADA` antes de ligar. */
export function estadoDaConexaoInngest(): string {
  return conexao?.state ?? 'DESCONECTADA'
}

/** Fecha a conexão (o SDK espera os pedidos em voo, já abortados pelo encerramento); não segura a saída mais que `prazoMs`. */
export async function fecharConexaoInngest(prazoMs = 5_000): Promise<void> {
  const atual = conexao
  conexao = undefined
  if (!atual) return
  let timer: NodeJS.Timeout | undefined
  await Promise.race([
    atual.close().catch(() => undefined),
    new Promise<void>((resolve) => {
      timer = setTimeout(resolve, prazoMs)
      timer.unref()
    }),
  ])
  if (timer) clearTimeout(timer)
}
