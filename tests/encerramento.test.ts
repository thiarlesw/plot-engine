// Encerramento do serviço: achado 8 da auditoria contra o Bun (06/12/2026). No SIGTERM, main.ts saía sem abortar as
// chamadas em curso, e os filhos detached (claude/agy) ficavam órfãos. Agora o parar() aborta tudo e espera os filhos.
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { reiniciarMarcaDeEncerramento } from '../src/inngest/desligamento'
import { abortarTodasExecucoesLocais, execucoesLocaisAtivas, registrarAbortDaSessao } from '../src/inngest/runs'
import { chamarTextoBruto } from '../src/livro/chamada'
import { encerrarServico, esperarExecucoesLocais } from '../src/main'
import { instalarClisFalsas } from './helpers/fake'
import { pastaTemp } from './helpers/tmp'

const pathOriginal = process.env.PATH
afterEach(() => {
  process.env.PATH = pathOriginal
  delete process.env.PLOT_DADOS_DIR
  reiniciarMarcaDeEncerramento()
})

const vivo = (pid: number) => {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

describe('encerramento do serviço', () => {
  it('aborta a chamada em curso e o filho da CLI morre antes do processo sair', async () => {
    const raiz = await pastaTemp('encerramento')
    process.env.PLOT_DADOS_DIR = join(raiz, 'dados')
    const fakes = await instalarClisFalsas(join(raiz, 'fakes'), { 'claude:escritor': [{ texto: 'x', esperaMs: 60_000 }] })
    process.env.PATH = `${fakes.bin}:${pathOriginal}`
    const { signal, liberar } = registrarAbortDaSessao('sessao-enc')
    const chamada = chamarTextoBruto(undefined, { run: 'sessao-enc', step: 'escrever', efeito: 'escrever', rodada: 0, papel: 'escritor' }, 'p', { abortSignal: signal }).finally(liberar)
    chamada.catch(() => undefined)
    let pid: number | undefined
    for (let i = 0; i < 100 && pid === undefined; i++) {
      pid = (await fakes.chamadas()).find((c) => c.papel === 'escritor')?.pid
      if (pid === undefined) await new Promise((r) => setTimeout(r, 50))
    }
    expect(pid).toBeDefined()
    expect(vivo(pid!)).toBe(true)
    expect(execucoesLocaisAtivas()).toBe(1)

    abortarTodasExecucoesLocais('serviço encerrando')
    await esperarExecucoesLocais(7_000)
    await expect(chamada).rejects.toThrow()
    expect(execucoesLocaisAtivas()).toBe(0)
    expect(vivo(pid!)).toBe(false)
  }, 15_000)
})

// Segunda auditoria contra o Bun, achado 4: o Promise.race de livro/chamada.ts liberava o contador no abort, antes de o
// filho sair, e o process.exit matava o timer do SIGKILL. Aqui o filho falso demora 800 ms para morrer no SIGTERM.
describe('encerramento espera o filho que demora a morrer', () => {
  it('o serviço só chama a saída depois de o filho morrer, mesmo com o SIGTERM atrasado', async () => {
    const raiz = await pastaTemp('encerramento-lento')
    process.env.PLOT_DADOS_DIR = join(raiz, 'dados')
    const fakes = await instalarClisFalsas(join(raiz, 'fakes'), { 'claude:escritor': [{ texto: 'x', esperaMs: 60_000, atrasoSigtermMs: 800 }] })
    process.env.PATH = `${fakes.bin}:${pathOriginal}`
    const { signal, liberar } = registrarAbortDaSessao('sessao-lenta')
    const chamada = chamarTextoBruto(undefined, { run: 'sessao-lenta', step: 'escrever', efeito: 'escrever', rodada: 0, papel: 'escritor' }, 'p', { abortSignal: signal }).finally(liberar)
    chamada.catch(() => undefined)
    let pid: number | undefined
    for (let i = 0; i < 100 && pid === undefined; i++) {
      pid = (await fakes.chamadas()).find((c) => c.papel === 'escritor')?.pid
      if (pid === undefined) await new Promise((r) => setTimeout(r, 50))
    }
    expect(pid).toBeDefined()
    // O fake registra o início antes de armar o atraso do SIGTERM; espera o handler estar armado.
    await new Promise((r) => setTimeout(r, 300))

    const servidor = { close: (cb: () => void) => cb() } as unknown as Parameters<typeof encerrarServico>[0]
    let vivoNaSaida: boolean | undefined
    let msAteSair = 0
    const inicio = Date.now()
    await encerrarServico(servidor, () => {
      vivoNaSaida = vivo(pid!)
      msAteSair = Date.now() - inicio
    })
    expect(vivoNaSaida).toBe(false)
    expect(msAteSair).toBeGreaterThanOrEqual(600)
    expect(execucoesLocaisAtivas()).toBe(0)
    const { readFile } = await import('node:fs/promises')
    const morte = (await readFile(join(raiz, 'fakes', 'chamadas.jsonl'), 'utf-8')).split('\n').filter(Boolean).map((l) => JSON.parse(l)).find((e) => e.evento === 'morte')
    expect(morte, 'o filho morreu pelo SIGTERM atrasado, não pelo SIGKILL').toBeDefined()
    await expect(chamada).rejects.toThrow()
  }, 15_000)
})
