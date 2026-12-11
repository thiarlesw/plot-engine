// O banco do motor é um arquivo SQLite (`plot-motor.db`, na pasta de dados do config.ts, `PLOT_DADOS_DIR`),
// configurado explicitamente com `PRAGMA journal_mode = WAL` e `PRAGMA busy_timeout = 5000`.
// As tabelas do motor usam o prefixo `plot_*` (`plot_recibos`, `plot_indisponibilidade`, `plot_memoria*`,
// `plot_runs` e `plot_decisoes`).
import { createClient, type Client } from '@libsql/client'
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { pastaDeDados } from './config'

/** Espera, em ms, por um banco travado antes de falhar com SQLITE_BUSY. */
export const BUSY_TIMEOUT_MS = 5000

const clientes = new Map<string, Client>()
const pragmasAplicados = new Map<string, Promise<void>>()

/** `file:` do `plot-motor.db` da pasta de dados atual, criando a pasta. */
export function urlDoBanco(): string {
  const pasta = pastaDeDados()
  mkdirSync(pasta, { recursive: true })
  return `file:${join(pasta, 'plot-motor.db')}`
}

async function aplicarPragmas(bruto: Client): Promise<void> {
  await bruto.execute('PRAGMA journal_mode = WAL')
  await bruto.execute(`PRAGMA busy_timeout = ${BUSY_TIMEOUT_MS}`)
}

function garantirPragmas(url: string, bruto: Client): Promise<void> {
  let promessa = pragmasAplicados.get(url)
  if (!promessa) {
    promessa = aplicarPragmas(bruto).catch((erro) => {
      pragmasAplicados.delete(url)
      throw erro
    })
    pragmasAplicados.set(url, promessa)
  }
  return promessa
}

/** Cliente das tabelas `plot_*` no `plot-motor.db` atual. Garante WAL e busy_timeout antes do primeiro uso. */
export function clienteDoBanco(): Client {
  const url = urlDoBanco()
  let cliente = clientes.get(url)
  if (!cliente) {
    const bruto = createClient({ url, timeout: BUSY_TIMEOUT_MS })
    cliente = new Proxy(bruto, {
      get(alvo, prop, receptor) {
        if (prop === 'execute' || prop === 'batch' || prop === 'transaction' || prop === 'executeMultiple') {
          const metodo = Reflect.get(alvo, prop, alvo) as (...args: unknown[]) => Promise<unknown>
          return async (...args: unknown[]) => {
            await garantirPragmas(url, alvo)
            return metodo.apply(alvo, args)
          }
        }
        const valor = Reflect.get(alvo, prop, receptor)
        return typeof valor === 'function' ? valor.bind(alvo) : valor
      },
    })
    clientes.set(url, cliente)
  }
  return cliente
}

/** Abre o `plot-motor.db` atual e aplica explicitamente WAL e busy_timeout. */
export async function inicializarBanco(): Promise<Client> {
  const cliente = clienteDoBanco()
  await cliente.execute('SELECT 1')
  return cliente
}
