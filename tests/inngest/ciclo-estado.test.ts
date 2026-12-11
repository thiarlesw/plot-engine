import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { iniciarOuObterCiclo, avancarCiclo, lerCiclo } from '../../src/inngest/ciclo-estado'
import { pastaTemp } from '../helpers/tmp'

describe('estado de ciclos', () => {
  it('cria, preserva configuração na continuação e avança uma vez por transição', async () => {
    process.env.PLOT_DADOS_DIR = await pastaTemp('ciclo-estado')
    const inicial = await iniciarOuObterCiclo('sessao-1', 'livro-1', 'run-1', 5, 3)
    expect(inicial).toMatchObject({ sessaoId: 'sessao-1', livro: 'livro-1', ciclo: 0, alvo: 5, teto: 3, runId: 'run-1' })
    const continua = await iniciarOuObterCiclo('sessao-1', 'livro-1', 'run-2')
    expect(continua).toMatchObject({ ciclo: 0, alvo: 5, teto: 3 })
    const avancado = await avancarCiclo('sessao-1', 0)
    expect(avancado.ciclo).toBe(1)
    // Replay da mesma transição não incrementa de novo; transição divergente falha.
    expect((await avancarCiclo('sessao-1', 0)).ciclo).toBe(1)
    await expect(avancarCiclo('sessao-1', 2)).rejects.toThrow(/divergente/)
    expect(await lerCiclo('sessao-1')).toMatchObject({ ciclo: 1, alvo: 5, teto: 3 })
    await expect(iniciarOuObterCiclo('sessao-1', 'livro-2', 'run-3')).rejects.toThrow(/pertence ao livro/)
    expect(readFileSync(join(process.env.PLOT_DADOS_DIR, 'plot-motor.db')).byteLength).toBeGreaterThan(0)
  })
})