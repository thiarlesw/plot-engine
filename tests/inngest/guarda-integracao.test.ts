import { createServer } from 'node:net'
import { describe, expect, it } from 'vitest'
import { exigirAmbienteDeTesteLimpo, portaEstaRespondendo } from './guarda-integracao'

describe('Guarda da suíte de integração (serviços e portas 8288/4112)', () => {
  it('aborta em português quando plot-motor-inngest.service ou plot-inngest.service estão ativos', async () => {
    await expect(
      exigirAmbienteDeTesteLimpo({
        verificarServico: async (s) => s === 'plot-motor-inngest.service',
        verificarPorta: async () => false,
      }),
    ).rejects.toThrow(/plot-motor-inngest\.service está ativo.*parar o serviço antes de rodar os testes/i)

    await expect(
      exigirAmbienteDeTesteLimpo({
        verificarServico: async (s) => s === 'plot-inngest.service',
        verificarPorta: async () => false,
      }),
    ).rejects.toThrow(/plot-inngest\.service está ativo.*parar o serviço antes de rodar os testes/i)
  })

  it('aborta em português quando 8288 ou 4112 já respondem', async () => {
    await expect(
      exigirAmbienteDeTesteLimpo({
        verificarServico: async () => false,
        verificarPorta: async (p) => p === 8288,
      }),
    ).rejects.toThrow(/porta 8288.*já está respondendo.*parar o serviço antes de rodar os testes/i)

    await expect(
      exigirAmbienteDeTesteLimpo({
        verificarServico: async () => false,
        verificarPorta: async (p) => p === 4112,
      }),
    ).rejects.toThrow(/porta 4112.*já está respondendo.*parar o serviço antes de rodar os testes/i)
  })

  it('detecta porta TCP respondendo e passa quando ambiente está limpo', async () => {
    const servidor = createServer()
    await new Promise<void>((resolve) => servidor.listen(0, '127.0.0.1', () => resolve()))
    const endereco = servidor.address() as { port: number }
    try {
      expect(await portaEstaRespondendo(endereco.port)).toBe(true)
    } finally {
      await new Promise<void>((resolve) => servidor.close(() => resolve()))
    }
    expect(await portaEstaRespondendo(endereco.port)).toBe(false)

    await expect(
      exigirAmbienteDeTesteLimpo({
        verificarServico: async () => false,
        verificarPorta: async () => false,
      }),
    ).resolves.toBeUndefined()
  })
})
