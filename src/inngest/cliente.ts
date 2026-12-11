// Cliente do motor Inngest local.
import { Inngest } from 'inngest'
import { RepeticaoSoNoDesligamento } from './repeticao'

export const INNGEST_APP_ID = 'plot-motor-inngest'
export const PORTA_APP = 4112
export const PORTA_INNGEST = 8288
export const ORIGEM_APP = `http://127.0.0.1:${PORTA_APP}`

/** Remove todas as variáveis `INNGEST_*` de `process.env` para que nunca cheguem às CLIs filhas. */
export function limparVariaveisInngestDoProcesso(env: NodeJS.ProcessEnv = process.env): void {
  for (const chave of Object.keys(env)) {
    if (chave.startsWith('INNGEST_')) delete env[chave]
  }
}

const envInicialInngest = { ...process.env }
limparVariaveisInngestDoProcesso(process.env)

export const INNGEST_SIGNING_KEY = envInicialInngest.INNGEST_SIGNING_KEY || undefined
export const INNGEST_SIGNING_KEY_FALLBACK = envInicialInngest.INNGEST_SIGNING_KEY_FALLBACK || undefined
export const INNGEST_EVENT_KEY = envInicialInngest.INNGEST_EVENT_KEY || undefined
export const URL_INNGEST = envInicialInngest.INNGEST_BASE_URL || `http://127.0.0.1:${PORTA_INNGEST}`
const INNGEST_DEV_FORCADO = envInicialInngest.INNGEST_DEV === '1'
export const PORTA_GATEWAY_CONNECT = 8289
/** Gateway WebSocket do `connect` no servidor self-hosted: mesmo host do Inngest, porta 8289 (docs: self-hosting). */
export const URL_GATEWAY_CONNECT =
  envInicialInngest.INNGEST_CONNECT_GATEWAY_URL || `ws://${new URL(URL_INNGEST).hostname}:${PORTA_GATEWAY_CONNECT}/v0/connect`

/**
 * Cliente local explícito. `baseUrl` aponta para o servidor Inngest em 127.0.0.1:8288.
 * Com `INNGEST_SIGNING_KEY` e `INNGEST_EVENT_KEY` definidas (e sem `INNGEST_DEV=1`),
 * autentica e verifica assinaturas com as chaves locais passadas por opção; sem elas (ou com `INNGEST_DEV=1`),
 * opera em modo dev local. As variáveis `INNGEST_*` já foram removidas de `process.env`.
 */
export function criarClienteInngest() {
  const temChaves = Boolean(INNGEST_SIGNING_KEY && INNGEST_EVENT_KEY)
  const dev = INNGEST_DEV_FORCADO || !temChaves
  return new Inngest({
    id: INNGEST_APP_ID,
    baseUrl: URL_INNGEST,
    isDev: dev,
    eventKey: INNGEST_EVENT_KEY || 'prova-local',
    ...(INNGEST_SIGNING_KEY ? { signingKey: INNGEST_SIGNING_KEY } : {}),
    ...(INNGEST_SIGNING_KEY_FALLBACK ? { signingKeyFallback: INNGEST_SIGNING_KEY_FALLBACK } : {}),
    checkpointing: true,
    // Só o desligamento do motor repete um step; todo outro erro falha a run de vez (inngest/repeticao.ts).
    middleware: [RepeticaoSoNoDesligamento],
  })
}
