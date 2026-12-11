// Guarda do ambiente para a suíte de integração: impede colisão com os serviços
// systemd ou processos já ouvindo nas portas 8288 (Inngest) e 4112 (app).
import { execFile } from 'node:child_process'
import { createConnection } from 'node:net'
import { promisify } from 'node:util'

const executar = promisify(execFile)

export const SERVICOS_PRODUCAO = ['plot-motor-inngest.service', 'plot-inngest.service'] as const
export const PORTAS_INTEGRACAO = [
  { porta: 8288, nome: 'Inngest' },
  { porta: 4112, nome: 'motor Plot' },
] as const

export async function servicoEstaAtivo(servico: string): Promise<boolean> {
  try {
    const { stdout } = await executar('systemctl', ['--user', 'is-active', servico], { timeout: 5_000 })
    const estado = stdout.trim()
    return estado === 'active' || estado === 'activating' || estado === 'reloading'
  } catch (erro) {
    const stdout = typeof (erro as { stdout?: unknown }).stdout === 'string' ? (erro as { stdout: string }).stdout.trim() : ''
    return stdout === 'active' || stdout === 'activating' || stdout === 'reloading'
  }
}

export function portaEstaRespondendo(porta: number, host = '127.0.0.1', timeoutMs = 500): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = createConnection({ host, port: porta })
    let encerrado = false
    const finalizar = (aberta: boolean) => {
      if (encerrado) return
      encerrado = true
      socket.destroy()
      resolve(aberta)
    }
    socket.setTimeout(timeoutMs)
    socket.once('connect', () => finalizar(true))
    socket.once('timeout', () => finalizar(false))
    socket.once('error', () => finalizar(false))
  })
}

export type DepsGuardaIntegracao = {
  verificarServico?: (servico: string) => Promise<boolean>
  verificarPorta?: (porta: number) => Promise<boolean>
}

export async function exigirAmbienteDeTesteLimpo(deps: DepsGuardaIntegracao = {}): Promise<void> {
  const verificarServico = deps.verificarServico ?? servicoEstaAtivo
  const verificarPorta = deps.verificarPorta ?? ((porta: number) => portaEstaRespondendo(porta))

  for (const servico of SERVICOS_PRODUCAO) {
    if (await verificarServico(servico)) {
      throw new Error(
        `Não é possível rodar os testes de integração: o serviço ${servico} está ativo. É preciso parar o serviço antes de rodar os testes (systemctl --user stop plot-motor-inngest).`,
      )
    }
  }

  for (const { porta, nome } of PORTAS_INTEGRACAO) {
    if (await verificarPorta(porta)) {
      throw new Error(
        `Não é possível rodar os testes de integração: a porta ${porta} (${nome}, 127.0.0.1:${porta}) já está respondendo. É preciso parar o serviço antes de rodar os testes (systemctl --user stop plot-motor-inngest).`,
      )
    }
  }
}
