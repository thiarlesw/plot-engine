// Run órfã: estado local `em_execucao` com a run do Inngest morta (queda real de 07/12/2026, capítulo de um livro de ensaio).
// A retomada confere o estado real no Inngest antes de recusar (runs.ts, reconciliarRunOrfa).
import { afterEach, describe, expect, it } from 'vitest'
import { clienteDoBanco } from '../../src/banco'
import { registrarEsperaDeCota } from '../../src/inngest/espera-de-cota'
import {
  marcarInterrompidasPeloDesligamento,
  marcarOrfasDeArranqueAnterior,
  limparMarcaDeDesligamento,
  obterRunLocal,
  reconciliarRunOrfa,
  reivindicarExecucao,
  reservarRetomada,
  reservarRun,
  type RunNoInngest,
} from '../../src/inngest/runs'
import { pastaTemp } from '../helpers/tmp'

afterEach(() => {
  delete process.env.PLOT_DADOS_DIR
  delete process.env.PLOT_PRAZO_RUN_ORFA_MS
})

let seq = 0
async function runEmExecucao(): Promise<string> {
  seq++
  const run = await reservarRun({ tipo: 'capitulo', livro: `livro-orfa-${seq}`, capitulo: 'P01', payload: { capitulo: 'P01', fase: 'escrita' } })
  await reivindicarExecucao(run.sessaoId, `inngest-${seq}`)
  return run.sessaoId
}

const consultor = (resposta: RunNoInngest | undefined) => async () => resposta

describe('reconciliação de run órfã', () => {
  it('FAILED com fim, CANCELLED com fim e inexistente viram falhou e a retomada passa', async () => {
    process.env.PLOT_DADOS_DIR = await pastaTemp('run-orfa-morta')
    for (const resposta of [{ status: 'FAILED', terminada: true }, { status: 'CANCELLED', terminada: true }, 'inexistente'] as const) {
      const id = await runEmExecucao()
      await expect(reservarRetomada(id)).rejects.toThrow(/em_execucao/)
      expect(await reconciliarRunOrfa(id, { consultar: consultor(resposta) })).toBe(true)
      const run = await obterRunLocal(id)
      expect(run?.estado).toBe('falhou')
      expect(String(run?.payload?.erro)).toMatch(/Run órfã/)
      expect((await reservarRetomada(id)).estado).toBe('reservada')
    }
  })

  it('run viva, FAILED sem fim (repetição pendente) e Inngest fora do ar não mexem no estado', async () => {
    process.env.PLOT_DADOS_DIR = await pastaTemp('run-orfa-viva')
    for (const resposta of [{ status: 'RUNNING', terminada: false }, { status: 'FAILED', terminada: false }, undefined] as const) {
      const id = await runEmExecucao()
      expect(await reconciliarRunOrfa(id, { consultar: consultor(resposta) })).toBe(false)
      expect((await obterRunLocal(id))?.estado).toBe('em_execucao')
    }
  })

  it('interrompida pelo desligamento e não repetida no prazo: cancela a zumbi no Inngest e marca falhou', async () => {
    process.env.PLOT_DADOS_DIR = await pastaTemp('run-orfa-zumbi')
    process.env.PLOT_PRAZO_RUN_ORFA_MS = '60000'
    const id = await runEmExecucao()
    const desligouEm = new Date('2026-12-07T18:00:00Z')
    await marcarInterrompidasPeloDesligamento([id], desligouEm)
    const zumbi = consultor({ status: 'RUNNING', terminada: false })
    const canceladas: string[] = []
    const cancelar = async (inngestRunId: string) => void canceladas.push(inngestRunId)

    // Dentro do prazo: o Inngest ainda pode repetir o step.
    expect(await reconciliarRunOrfa(id, { consultar: zumbi, cancelar, agora: new Date(desligouEm.getTime() + 30_000) })).toBe(false)
    expect(canceladas).toEqual([])
    // Passado o prazo sem repetição: a fila se perdeu.
    expect(await reconciliarRunOrfa(id, { consultar: zumbi, cancelar, agora: new Date(desligouEm.getTime() + 61_000) })).toBe(true)
    expect(canceladas).toEqual([`inngest-${seq}`])
    const retomada = await reservarRetomada(id)
    expect(retomada.payload?.desligamento).toBeUndefined()
  })

  it('o step repetido pelo Inngest apaga a marca: a run não é dada como perdida', async () => {
    process.env.PLOT_DADOS_DIR = await pastaTemp('run-orfa-repetida')
    process.env.PLOT_PRAZO_RUN_ORFA_MS = '1'
    const id = await runEmExecucao()
    await marcarInterrompidasPeloDesligamento([id], new Date('2026-12-07T18:00:00Z'))
    expect((await obterRunLocal(id))?.payload?.desligamento).toBeDefined()
    await limparMarcaDeDesligamento(id)
    expect((await obterRunLocal(id))?.payload?.desligamento).toBeUndefined()
    expect(await reconciliarRunOrfa(id, { consultar: consultor({ status: 'RUNNING', terminada: false }) })).toBe(false)
  })

  it('marcarOrfasDeArranqueAnterior marca sub-run em queda seca, preserva livro/cota futura/marca existente e destrava retomada', async () => {
    process.env.PLOT_DADOS_DIR = await pastaTemp('run-orfa-arranque')
    process.env.PLOT_PRAZO_RUN_ORFA_MS = '60000'
    const queda = await runEmExecucao()
    const revisaoAto = await reservarRun({ tipo: 'revisao-de-ato', livro: 'livro-ato-arranque', capitulo: 'A1', payload: { fase: 'revisao' } })
    await reivindicarExecucao(revisaoAto.sessaoId, 'inngest-ato')
    const livro = await reservarRun({ tipo: 'livro', livro: 'livro-orquestrador-arranque', payload: { fase: 'executando' } })
    await clienteDoBanco().execute({
      sql: `UPDATE plot_runs SET estado = 'em_execucao', inngest_run_id = 'inngest-livro' WHERE sessao_id = ?`,
      args: [livro.sessaoId],
    })
    const comCotaFutura = await runEmExecucao()
    const agora = new Date('2026-12-07T18:00:00Z')
    await registrarEsperaDeCota(comCotaFutura, {
      cli: 'claude',
      motivo: '429',
      ate: new Date(agora.getTime() + 120_000).toISOString(),
      tentativa: 1,
      desde: agora.toISOString(),
    })
    const comMarca = await runEmExecucao()
    const marcaAnterior = new Date('2026-12-07T17:50:00Z')
    await marcarInterrompidasPeloDesligamento([comMarca], marcaAnterior)

    const marcadas = await marcarOrfasDeArranqueAnterior(agora)
    expect(marcadas).toBe(2)

    expect((await obterRunLocal(queda))?.payload?.desligamento).toEqual({ em: agora.toISOString(), origem: 'arranque' })
    expect((await obterRunLocal(revisaoAto.sessaoId))?.payload?.desligamento).toEqual({ em: agora.toISOString(), origem: 'arranque' })
    expect((await obterRunLocal(livro.sessaoId))?.payload?.desligamento).toBeUndefined()
    expect((await obterRunLocal(comCotaFutura))?.payload?.desligamento).toBeUndefined()
    expect((await obterRunLocal(comMarca))?.payload?.desligamento).toEqual({ em: marcaAnterior.toISOString() })

    const zumbi = consultor({ status: 'RUNNING', terminada: false })
    const canceladas: string[] = []
    const cancelar = async (inngestRunId: string) => void canceladas.push(inngestRunId)
    const esperadoInngestId = (await obterRunLocal(queda))?.inngestRunId
    expect(await reconciliarRunOrfa(queda, { consultar: zumbi, cancelar, agora: new Date(agora.getTime() + 61_000) })).toBe(true)
    expect(canceladas).toEqual([esperadoInngestId])
    expect((await reservarRetomada(queda)).estado).toBe('reservada')
  })

  it('espera de cota vencida há mais que o prazo sem retomada do Inngest cancela a zumbi e libera retomada', async () => {
    process.env.PLOT_DADOS_DIR = await pastaTemp('run-orfa-cota-vencida')
    process.env.PLOT_PRAZO_RUN_ORFA_MS = '60000'
    const id = await runEmExecucao()
    const cotaAte = new Date('2026-12-07T18:00:00Z')
    await registrarEsperaDeCota(id, {
      cli: 'claude',
      motivo: '429',
      ate: cotaAte.toISOString(),
      tentativa: 1,
      desde: new Date(cotaAte.getTime() - 60_000).toISOString(),
    })
    const zumbi = consultor({ status: 'RUNNING', terminada: false })
    const canceladas: string[] = []
    const cancelar = async (inngestRunId: string) => void canceladas.push(inngestRunId)

    expect(await reconciliarRunOrfa(id, { consultar: zumbi, cancelar, agora: new Date(cotaAte.getTime() + 30_000) })).toBe(false)
    expect(canceladas).toEqual([])
    expect(await reconciliarRunOrfa(id, { consultar: zumbi, cancelar, agora: new Date(cotaAte.getTime() + 61_000) })).toBe(true)
    expect(canceladas).toHaveLength(1)
    expect((await obterRunLocal(id))?.payload?.erro).toMatch(/espera de cota/)
    expect((await reservarRetomada(id)).estado).toBe('reservada')
  })

  it('COMPLETED sem endedAt com desligamento vencido vira falhou sem chamar cancelar; COMPLETED com endedAt não vira', async () => {
    process.env.PLOT_DADOS_DIR = await pastaTemp('run-orfa-completed')
    process.env.PLOT_PRAZO_RUN_ORFA_MS = '60000'
    const falsaCompleta = await runEmExecucao()
    const completaReal = await runEmExecucao()
    const desligouEm = new Date('2026-12-07T18:00:00Z')
    await marcarInterrompidasPeloDesligamento([falsaCompleta, completaReal], desligouEm)
    const canceladas: string[] = []
    const cancelar = async (inngestRunId: string) => void canceladas.push(inngestRunId)
    const depois = new Date(desligouEm.getTime() + 61_000)

    expect(
      await reconciliarRunOrfa(falsaCompleta, {
        consultar: consultor({ status: 'COMPLETED', terminada: false }),
        cancelar,
        agora: depois,
      }),
    ).toBe(true)
    expect(canceladas).toEqual([])
    expect((await reservarRetomada(falsaCompleta)).estado).toBe('reservada')

    expect(
      await reconciliarRunOrfa(completaReal, {
        consultar: consultor({ status: 'COMPLETED', terminada: true }),
        cancelar,
        agora: depois,
      }),
    ).toBe(false)
    expect((await obterRunLocal(completaReal))?.estado).toBe('em_execucao')
  })
})
