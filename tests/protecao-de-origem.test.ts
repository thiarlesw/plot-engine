// Proteção das rotas `/plot/*`: Host, Origin e Content-Type no servidor Hono (127.0.0.1:4112).
import { Hono } from 'hono'
import { describe, expect, it } from 'vitest'
import { criarProtecaoDeOrigem, HOST_DO_MOTOR } from '../src/rotas/protecao-de-origem'

const app = () => {
  const a = new Hono()
  a.use('/plot/*', criarProtecaoDeOrigem(HOST_DO_MOTOR))
  a.all('*', (c) => c.json({ passou: true }))
  return a
}
const JSON_HEADERS = { host: '127.0.0.1:4112', 'content-type': 'application/json' }
const pedir = (caminho: string, headers: Record<string, string>, metodo = 'POST') =>
  app().request(caminho, { method: metodo, headers, body: metodo === 'GET' ? undefined : '{}' })

describe('proteção das rotas /plot/*', () => {
  it.each(['/plot/capitulos', '/plot/revisoes-de-ato', '/plot/decidir', '/plot/limpar-indisponibilidade'])(
    '%s: pedido normal (curl) passa, com ou sem Origin igual ao do motor',
    async (caminho) => {
      expect((await pedir(caminho, JSON_HEADERS)).status).toBe(200)
      expect((await pedir(caminho, { ...JSON_HEADERS, origin: 'http://127.0.0.1:4112' })).status).toBe(200)
      expect((await pedir(caminho, { ...JSON_HEADERS, 'content-type': 'Application/JSON; charset=utf-8' })).status).toBe(200)
    },
  )

  it.each([['http://evil.example'], ['http://localhost:4112'], ['http://127.0.0.1:4111'], ['null']])(
    'Origin %s é recusada com 403',
    async (origin) => {
      const r = await pedir('/plot/decidir', { ...JSON_HEADERS, origin })
      expect(r.status).toBe(403)
      expect(await r.json()).toMatchObject({ aceita: false, mensagem: expect.stringMatching(/outro site/) })
    },
  )

  it.each([['localhost:4112'], ['evil.example:4112'], ['127.0.0.1:80'], ['127.0.0.1']])('Host %s é recusado com 403', async (host) => {
    const r = await pedir('/plot/decidir', { ...JSON_HEADERS, host })
    expect(r.status).toBe(403)
    expect(await r.json()).toMatchObject({ aceita: false, mensagem: expect.stringMatching(/127\.0\.0\.1:4112/) })
  })

  it.each([[undefined], ['text/plain'], ['application/x-www-form-urlencoded'], ['multipart/form-data; boundary=x']])(
    'POST com Content-Type %s é recusado com 415',
    async (tipo) => {
      const headers: Record<string, string> = { host: '127.0.0.1:4112' }
      if (tipo) headers['content-type'] = tipo
      const r = await pedir('/plot/decidir', headers)
      expect(r.status).toBe(415)
      expect(await r.json()).toMatchObject({ aceita: false, mensagem: expect.stringMatching(/application\/json/) })
    },
  )

  it('GET sem Content-Type passa; GET com Host errado não', async () => {
    expect((await pedir('/plot/saude', { host: '127.0.0.1:4112' }, 'GET')).status).toBe(200)
    expect((await pedir('/plot/saude', { host: 'evil.example' }, 'GET')).status).toBe(403)
  })

  it('não toca a rota /api/inngest (comunicação com o servidor Inngest)', async () => {
    const r = await app().request('/api/inngest', { method: 'GET', headers: { host: 'localhost:4112' } })
    expect(r.status).toBe(200)
  })
})
