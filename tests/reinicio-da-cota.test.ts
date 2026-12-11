// Espera de cota até o horário que a CLI informa (inngest/reinicio-da-cota.ts + inngest/espera-de-cota.ts).
// Sem CLI e sem Inngest: um step falso que executa e memoriza, e relógio simulado só para Date.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { clienteDoBanco } from '../src/banco'
import { passoPago, type StepComEspera } from '../src/inngest/espera-de-cota'
import { reinicioDaCota, reinicioDoTexto, resetsAtDoJson } from '../src/inngest/reinicio-da-cota'
import { CliCallError } from '../src/models/cli-model'
import { pastaTemp } from './helpers/tmp'

// 2026-12-10 12:00 UTC = 09:00 em São Paulo (UTC-3, sem horário de verão) = 21:00 em Tóquio (UTC+9).
const AGORA = new Date('2026-12-10T12:00:00.000Z')
const MIN = 60_000

beforeEach(async () => {
  process.env.PLOT_DADOS_DIR = await pastaTemp('reinicio-cota')
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(AGORA)
})
afterEach(() => {
  vi.useRealTimers()
  delete process.env.PLOT_DADOS_DIR
  delete process.env.PLOT_COTA_TENTATIVAS
})

function erroDeCota(mensagem: string, data?: unknown): CliCallError {
  return new CliCallError({ cli: 'claude', message: mensagem, url: 'cli://claude', statusCode: 429, responseBody: mensagem, data })
}

/** Step falso: executa o `run`, memoriza por id (como o Inngest) e anota os `waitForEvent` (campo `dormiu`: o tempo-limite de cada espera). */
function stepFalso() {
  const memo = new Map<string, unknown>()
  const dormiu: Array<{ id: string; ate: Date }> = []
  const step: StepComEspera = {
    run: async (id, fn) => {
      if (!memo.has(id)) memo.set(id, await fn())
      return memo.get(id) as never
    },
    waitForEvent: async (id, opts) => {
      dormiu.push({ id, ate: new Date(opts.timeout) })
      return null
    },
  }
  return { step, dormiu }
}

/** Falha com `erro` nas primeiras `falhas` chamadas e depois responde `ok`. */
async function rodar(erro: CliCallError, falhas = 1) {
  const { step, dormiu } = stepFalso()
  let chamadas = 0
  const resultado = await passoPago({
    step,
    stepId: 'escreve',
    sessaoId: 'sessao-cota',
    fn: async () => {
      if (chamadas++ < falhas) throw erro
      return 'ok'
    },
  })
  return { resultado, dormiu }
}

const mais = (ms: number) => new Date(AGORA.getTime() + ms).toISOString()

describe('espera de cota até o horário informado pela CLI', () => {
  it('texto de 5 horas com am: a hora já passou em São Paulo, então é amanhã, mais 2 minutos', async () => {
    const { resultado, dormiu } = await rodar(erroDeCota("You've hit your 5-hour limit · resets 6:50am (America/Sao_Paulo)"))
    expect(resultado).toBe('ok')
    expect(dormiu).toHaveLength(1)
    expect(dormiu[0].ate.toISOString()).toBe('2026-12-11T09:52:00.000Z') // 06:50 em São Paulo = 09:50Z, +2 min
  })

  it('texto com pm: hoje mesmo, ainda no futuro', async () => {
    const { dormiu } = await rodar(erroDeCota("You've hit your 5-hour limit · resets 4:10pm (America/Sao_Paulo)"))
    expect(dormiu[0].ate.toISOString()).toBe('2026-12-10T19:12:00.000Z') // 16:10 em São Paulo = 19:10Z, +2 min
  })

  it('hora já passada hoje vira o dia seguinte; hora ainda por vir fica hoje', () => {
    const agora = AGORA.getTime()
    expect(new Date(reinicioDoTexto('resets 8:59am (America/Sao_Paulo)', agora)!).toISOString()).toBe('2026-12-11T11:59:00.000Z')
    expect(new Date(reinicioDoTexto('resets 9:01am (America/Sao_Paulo)', agora)!).toISOString()).toBe('2026-12-10T12:01:00.000Z')
  })

  it('fuso diferente do local: a hora vale no fuso informado', async () => {
    const { dormiu } = await rodar(erroDeCota("You've hit your 5-hour limit · resets 2:10am (Asia/Tokyo)"))
    expect(dormiu[0].ate.toISOString()).toBe('2026-12-10T17:12:00.000Z') // 02:10 de 11/12 em Tóquio = 17:10Z de 10/12
  })

  it('formato sem minutos, 12am e 12pm', () => {
    const agora = AGORA.getTime()
    expect(new Date(reinicioDoTexto('resets 6pm (America/Sao_Paulo)', agora)!).toISOString()).toBe('2026-12-10T21:00:00.000Z')
    expect(new Date(reinicioDoTexto('resets 12am (America/Sao_Paulo)', agora)!).toISOString()).toBe('2026-12-11T03:00:00.000Z')
    expect(new Date(reinicioDoTexto('resets 12pm (America/Sao_Paulo)', agora)!).toISOString()).toBe('2026-12-10T15:00:00.000Z')
  })

  it('limite semanal com data', () => {
    const agora = AGORA.getTime()
    expect(new Date(reinicioDoTexto("You've hit your weekly limit · resets Dec 14, 6am (America/Sao_Paulo)", agora)!).toISOString()).toBe(
      '2026-12-14T09:00:00.000Z',
    )
    expect(new Date(reinicioDoTexto('weekly limit · resets 14 Dec at 6:30am (America/Sao_Paulo)', agora)!).toISOString()).toBe('2026-12-14T09:30:00.000Z')
  })

  it('resetsAt estruturado vale mais que o texto, em qualquer ponto do JSON', async () => {
    const reinicio = AGORA.getTime() + 3 * 60 * MIN
    const data = { type: 'result', is_error: true, apiErrorParams: { rate_limit_info: { status: 'rejected', resetsAt: Math.floor(reinicio / 1000) } } }
    expect(resetsAtDoJson(data)).toBe(Math.floor(reinicio / 1000) * 1000)
    const { dormiu } = await rodar(erroDeCota("You've hit your 5-hour limit · resets 6:50am (America/Sao_Paulo)", data))
    expect(dormiu[0].ate.toISOString()).toBe(new Date(Math.floor(reinicio / 1000) * 1000 + 2 * MIN).toISOString())
  })

  it('grava o horário e o motivo (texto da CLI) em plot_runs', async () => {
    const banco = clienteDoBanco()
    const { registrarSessao } = await import('../src/inngest/ciclo-estado')
    await registrarSessao('sessao-gravada', 'livro-x') // a linha precisa existir para o UPDATE acertar
    const { step } = stepFalso()
    let chamadas = 0
    let visto: unknown
    await passoPago({
      step: {
        run: step.run,
        waitForEvent: async () => {
          const l = await banco.execute({ sql: 'SELECT cota_ate, cota_info FROM plot_runs WHERE sessao_id = ?', args: ['sessao-gravada'] })
          visto = l.rows[0]
        },
      },
      stepId: 'escreve',
      sessaoId: 'sessao-gravada',
      fn: async () => {
        if (chamadas++ < 1) throw erroDeCota("You've hit your 5-hour limit · resets 4:10pm (America/Sao_Paulo)")
        return 'ok'
      },
    })
    const linha = visto as { cota_ate: string; cota_info: string }
    expect(linha.cota_ate).toBe('2026-12-10T19:12:00.000Z')
    const info = JSON.parse(linha.cota_info)
    expect(info.ate).toBe('2026-12-10T19:12:00.000Z')
    expect(info.motivo).toContain('resets 4:10pm (America/Sao_Paulo)')
    expect(info.origem).toBe('texto')
    expect(info.tentativa).toBe(1)
  })

  it('texto irreconhecível: cai no backoff de 15 minutos, como antes', async () => {
    const { dormiu } = await rodar(erroDeCota('429 quota exceeded'))
    expect(dormiu[0].ate.toISOString()).toBe(mais(15 * MIN))
  })

  it('instante absurdo (mais de 8 dias, no passado, fuso inexistente): cai no backoff', async () => {
    const trintaDias = Math.floor((AGORA.getTime() + 30 * 24 * 60 * MIN) / 1000)
    const passado = Math.floor((AGORA.getTime() - 60 * MIN) / 1000)
    for (const erro of [
      erroDeCota('rate limit', { rate_limit_info: { resetsAt: trintaDias } }),
      erroDeCota('rate limit', { rate_limit_info: { resetsAt: passado } }),
      erroDeCota('weekly limit · resets Jan 30, 6am (America/Sao_Paulo)'),
      erroDeCota('weekly limit · resets Dec 1, 6am (America/Sao_Paulo)'), // data já passada: só vale o ano seguinte, longe demais
      erroDeCota('5-hour limit · resets 6:50am (Mars/Olympus)'),
    ]) {
      const { dormiu } = await rodar(erro)
      expect(dormiu[0].ate.toISOString()).toBe(mais(15 * MIN))
    }
  })

  it('conta como tentativa normal: o teto de tentativas continua valendo', async () => {
    process.env.PLOT_COTA_TENTATIVAS = '2'
    const { step, dormiu } = stepFalso()
    await expect(
      passoPago({
        step,
        stepId: 'escreve',
        sessaoId: 's',
        fn: async () => {
          throw erroDeCota("You've hit your 5-hour limit · resets 4:10pm (America/Sao_Paulo)")
        },
      }),
    ).rejects.toThrow(/depois de 2 espera/)
    expect(dormiu.map((d) => d.id)).toEqual(['escreve:cota-t1:aguardar', 'escreve:cota-t2:aguardar'])
  })

  it('reinicioDaCota: sem fonte, devolve undefined', () => {
    expect(reinicioDaCota({}, AGORA)).toBeUndefined()
    expect(reinicioDaCota({ texto: 'nada aqui' }, AGORA)).toBeUndefined()
  })
})

describe('espera de cota por evento (step.waitForEvent)', () => {
  /** Step falso cujo waitForEvent registra as opções e devolve o que o teste mandar (evento ou null de timeout). */
  function stepComEvento(retorno: unknown) {
    const memo = new Map<string, unknown>()
    const esperas: Array<{ id: string; opts: { event: string; timeout: Date | string | number; if?: string } }> = []
    const step: StepComEspera = {
      run: async (id, fn) => {
        if (!memo.has(id)) memo.set(id, await fn())
        return memo.get(id) as never
      },
      waitForEvent: async (id, opts) => {
        esperas.push({ id, opts })
        return retorno
      },
    }
    return { step, esperas }
  }

  async function rodarCom(retorno: unknown) {
    const { step, esperas } = stepComEvento(retorno)
    let chamadas = 0
    const resultado = await passoPago({
      step,
      stepId: 'escreve',
      sessaoId: 'sessao-evento',
      fn: async () => {
        if (chamadas++ === 0) throw erroDeCota("You've hit your 5-hour limit · resets 4:10pm (America/Sao_Paulo)")
        return 'ok'
      },
    })
    return { resultado, chamadas, esperas }
  }

  it('evento antes do timeout: repete a chamada, com o id novo, o evento certo e o filtro da CLI', async () => {
    const { resultado, chamadas, esperas } = await rodarCom({ name: 'plot/cota.liberada', data: { cli: 'claude' } })
    expect(resultado).toBe('ok')
    expect(chamadas).toBe(2)
    expect(esperas).toHaveLength(1)
    expect(esperas[0].id).toBe('escreve:cota-t1:aguardar')
    expect(esperas[0].id).not.toMatch(/:esperar$/)
    expect(esperas[0].opts.event).toBe('plot/cota.liberada')
    expect(esperas[0].opts.if).toBe('async.data.cli == "claude"')
    expect(new Date(esperas[0].opts.timeout).toISOString()).toBe('2026-12-10T19:12:00.000Z')
  })

  it('timeout vencido (null): segue igual, repete a chamada', async () => {
    const { resultado, chamadas, esperas } = await rodarCom(null)
    expect(resultado).toBe('ok')
    expect(chamadas).toBe(2)
    expect(esperas.map((e) => e.id)).toEqual(['escreve:cota-t1:aguardar'])
  })
})
