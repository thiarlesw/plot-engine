// Entrada de produção do motor Plot no Inngest.
import type { ServerType } from '@hono/node-server'
import type { Server } from 'node:http'
import { inicializarBanco } from './banco'
import { prepararTabelaRuns } from './inngest/ciclo-estado'
import { MOTIVO_DESLIGAMENTO } from './inngest/desligamento'
import { limparVariaveisInngestDoProcesso, PORTA_APP } from './inngest/cliente'
import { fecharConexaoInngest, ligarAoInngest } from './inngest/conexao'
import { validarPastaDeDadosDeProva } from './inngest/guarda-dados'
import {
  abortarTodasExecucoesLocais,
  execucoesLocaisAtivas,
  marcarInterrompidasPeloDesligamento,
  marcarOrfasDeArranqueAnterior,
  sessoesComChamadaEmCurso,
} from './inngest/runs'
import { iniciarServidor } from './inngest/servidor'
import { chamadasDeCliEmCurso } from './livro/chamada'

export async function fecharServidorRapidamente(servidor: ServerType, graceMs = 2_000): Promise<void> {
  const saida = new Promise<void>((resolve) => servidor.close(() => resolve()))
  const httpServer = servidor as Server
  if (typeof httpServer.closeAllConnections === 'function') httpServer.closeAllConnections()
  let timer: NodeJS.Timeout | undefined
  await Promise.race([
    saida,
    new Promise<void>((resolve) => {
      timer = setTimeout(resolve, graceMs)
      timer.unref()
    }),
  ])
  if (timer) clearTimeout(timer)
}

/** Prazo de cortesia do runChild (5 s até o SIGKILL) mais folga para o processo fechar. */
const PRAZO_PARA_FILHOS_MS = 7_000

/**
 * Espera as chamadas da run e os filhos das CLIs terminarem. Os controladores de abort se soltam assim que o abort chega;
 * o filho só morre depois (SIGTERM, ou SIGKILL após 5 s): por isso a espera conta também `chamadasDeCliEmCurso`, que só
 * cai no `close` do filho (segunda auditoria contra o Bun, achado 4). O laço mantém o processo vivo até o SIGKILL.
 */
export async function esperarExecucoesLocais(prazoMs: number): Promise<void> {
  const limite = Date.now() + prazoMs
  while ((execucoesLocaisAtivas() > 0 || chamadasDeCliEmCurso() > 0) && Date.now() < limite) await new Promise((r) => setTimeout(r, 50))
}

async function main() {
  validarPastaDeDadosDeProva()
  limparVariaveisInngestDoProcesso()
  await inicializarBanco()
  await prepararTabelaRuns()
  await marcarOrfasDeArranqueAnterior()

  const servidor = await iniciarServidor()
  const endereco = servidor.address()
  console.log(JSON.stringify({ evento: 'app-pronta', porta: PORTA_APP, endereco }))
  // connect: a app abre o WebSocket ao gateway do Inngest e se sincroniza sozinha (inngest/conexao.ts).
  void ligarAoInngest()

  const parar = () => encerrarServico(servidor)
  process.on('SIGTERM', parar)
  process.on('SIGINT', parar)
}

/**
 * Antes de sair, aborta as chamadas em curso e espera os filhos fecharem (SIGTERM ao grupo, SIGKILL após 5 s, em
 * models/cli-model.ts): sem isso, os claude/agy detached ficavam órfãos (achado 8 da auditoria contra o Bun). `sair` é
 * trocável só para o teste provar que ele vem depois da morte do filho.
 *
 * Ordem do dreno do `connect` (deploying-functions/connect, estado CLOSING): primeiro o fechamento da conexão, que
 * manda WORKER_PAUSE ao gateway (nenhum step novo vem para cá) e espera os steps em voo; depois o abort das chamadas
 * pagas com `DesligamentoDoMotorError`, que faz o step em voo terminar com erro retentável; o SDK entrega esse
 * resultado ao Inngest antes de a conexão fechar, e o Inngest repete o step quando o motor volta (inngest/repeticao.ts).
 * Esperar o step pago terminar não serve: ele dura até 45 min.
 */
export async function encerrarServico(servidor: ServerType, sair: (codigo: number) => void = (codigo) => process.exit(codigo)): Promise<void> {
  const conexaoFechada = fecharConexaoInngest(PRAZO_PARA_FILHOS_MS + 5_000)
  const interrompidas = sessoesComChamadaEmCurso()
  abortarTodasExecucoesLocais(MOTIVO_DESLIGAMENTO)
  await marcarInterrompidasPeloDesligamento(interrompidas).catch((erro) => console.error(erro))
  await esperarExecucoesLocais(PRAZO_PARA_FILHOS_MS)
  await conexaoFechada
  await fecharServidorRapidamente(servidor)
  sair(0)
}

if (!process.env.VITEST) {
  main().catch((erro) => {
    console.error(erro)
    process.exit(1)
  })
}
