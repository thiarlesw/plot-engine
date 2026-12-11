// CLIs que o motor não chama mais porque a conta delas respondeu `account_on_hold` ou erro de autenticação. A marca fica
// numa tabela do banco do motor (`plot_indisponibilidade`, em banco.ts), e não em memória: o serviço é desligado e religado
// entre trabalhos e tem `Restart=always`, e uma marca em RAM voltaria a chamar a conta suspensa depois de qualquer
// reinício (auditoria cega 2, B2).
//
// Regra de não repetir: conta em espera ou login recusado não se resolvem sozinhos, e cada chamada seguinte abriria um
// processo novo sem memória do erro anterior.
//
// Quando a marca sai: SÓ de propósito, por `POST /plot/limpar-indisponibilidade`, depois de o dono resolver a conta. Sem
// prazo: um prazo faria o motor voltar a chamar, sem ninguém ter olhado, uma conta recusada.
import { clienteDoBanco } from '../banco'

export type LoggerDoMotor = { warn(mensagem: string): void }
export type RegistradorDeLog = { getLogger(): LoggerDoMotor }

export type Indisponibilidade = { cli: string; motivo: string; statusCode: 401 | 403; em: Date }

const TABELA = 'plot_indisponibilidade'

async function prepararTabela() {
  const banco = clienteDoBanco()
  await banco.execute(`CREATE TABLE IF NOT EXISTS ${TABELA} (cli TEXT PRIMARY KEY, motivo TEXT NOT NULL, status_code INTEGER NOT NULL, criado_em TEXT NOT NULL)`)
  return banco
}

function daLinha(linha: Record<string, unknown>): Indisponibilidade {
  return { cli: String(linha.cli), motivo: String(linha.motivo), statusCode: Number(linha.status_code) as 401 | 403, em: new Date(String(linha.criado_em)) }
}

/** A primeira marca de uma CLI vale; as seguintes não mudam o motivo nem o horário (`INSERT OR IGNORE`, uma instrução). */
export async function marcar(cli: string, motivo: string, statusCode: 401 | 403): Promise<void> {
  const banco = await prepararTabela()
  await banco.execute({ sql: `INSERT OR IGNORE INTO ${TABELA} (cli, motivo, status_code, criado_em) VALUES (?, ?, ?, ?)`, args: [cli, motivo, statusCode, new Date().toISOString()] })
}

/** A marca da CLI, ou `undefined` se ela está liberada. Lida do banco a cada chamada: é o banco que decide. */
export async function marcaDe(cli: string): Promise<Indisponibilidade | undefined> {
  const banco = await prepararTabela()
  const r = await banco.execute({ sql: `SELECT cli, motivo, status_code, criado_em FROM ${TABELA} WHERE cli = ?`, args: [cli] })
  return r.rows[0] ? daLinha(r.rows[0]) : undefined
}

export async function marcas(): Promise<Indisponibilidade[]> {
  const banco = await prepararTabela()
  return (await banco.execute(`SELECT cli, motivo, status_code, criado_em FROM ${TABELA} ORDER BY criado_em`)).rows.map(daLinha)
}

/** Libera a CLI. Devolve se havia marca. */
export async function limpar(cli: string): Promise<boolean> {
  const banco = await prepararTabela()
  return (await banco.execute({ sql: `DELETE FROM ${TABELA} WHERE cli = ?`, args: [cli] })).rowsAffected > 0
}

// O que já foi para o log neste processo. É só para não repetir a linha; quem decide é o banco.
const registradas = new Set<string>()

/** Escreve no log do motor a marca que ainda não foi escrita por este processo. */
export async function registrarMarcasNoLog(registrador: RegistradorDeLog): Promise<void> {
  for (const marca of await marcas()) {
    const chave = `${marca.cli}@${marca.em.toISOString()}`
    if (registradas.has(chave)) continue
    registradas.add(chave)
    registrador.getLogger().warn(`CLI ${marca.cli} marcada como indisponível por conta (HTTP ${marca.statusCode}) em ${marca.em.toISOString()}: ${marca.motivo}. Nenhuma chamada a ela até a marca ser limpa (POST /plot/limpar-indisponibilidade).`)
  }
}
