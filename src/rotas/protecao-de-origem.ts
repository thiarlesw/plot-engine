// Proteção das rotas próprias `/plot/*` contra pedido vindo de outro site (CSRF) e contra nome de host forjado
// (DNS rebinding). O acesso é só por 127.0.0.1, mas uma página aberta no navegador do dono pode mandar um POST
// para `http://127.0.0.1:4112/plot/decidir` ("formulário simples", sem preflight). Por isso três recusas:
// - `Host` diferente de `127.0.0.1:4112` (cobre o rebinding: um nome de outro site apontando para 127.0.0.1);
// - método que não é de leitura sem `Content-Type: application/json` (um formulário de outro site não consegue mandar esse
//   tipo sem preflight);
// - `Origin` presente e diferente de `http://127.0.0.1:4112` (inclui `Origin: null`).
// Sem `Origin` (curl, o Claude Code) passa.
import type { Context, MiddlewareHandler } from 'hono'

export const HOST_DO_MOTOR = '127.0.0.1:4112'
export const ORIGEM_DO_MOTOR = `http://${HOST_DO_MOTOR}`

const LEITURA = new Set(['GET', 'HEAD', 'OPTIONS'])

function recusar(c: Context, status: 403 | 415, mensagem: string) {
  return c.json({ aceita: false, mensagem: `${mensagem} Nada foi alterado.` }, status)
}

export function criarProtecaoDeOrigem(host = HOST_DO_MOTOR): MiddlewareHandler {
  const origemEsperada = `http://${host}`
  return async (c, next) => {
    if (c.req.header('host') !== host) {
      return recusar(c, 403, `Pedido recusado: o endereço precisa ser ${host}.`)
    }
    const origem = c.req.header('origin')
    if (origem !== undefined && origem !== origemEsperada) {
      return recusar(c, 403, 'Pedido recusado: ele veio de outro site.')
    }
    if (!LEITURA.has(c.req.method)) {
      const tipo = c.req.header('content-type')?.split(';')[0]?.trim().toLowerCase()
      if (tipo !== 'application/json') {
        return recusar(c, 415, 'Pedido recusado: envie o corpo como JSON, com o cabeçalho Content-Type: application/json.')
      }
    }
    return next()
  }
}

export const protecaoDeOrigem: MiddlewareHandler = criarProtecaoDeOrigem()

export const protecoesDasRotasDoMotor = [{ path: '/plot/*', handler: protecaoDeOrigem }]
