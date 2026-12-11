// Retomada automática de sub-run pela esteira do livro, sem servidor Inngest: o handler roda com um `step` falso que
// executa cada step na hora, e o `invoke` falso faz o papel da sub-run (reivindica, falha ou conclui no SQLite).
// Nenhuma porta aberta, nenhuma CLI.
import { execFileSync } from 'node:child_process'
import { mkdir, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { prepararTabelaRuns } from '../src/inngest/ciclo-estado'
import { criarFuncaoLivro, type PayloadLivro } from '../src/inngest/livro'
import { marcar } from '../src/models/indisponibilidade'
import {
  marcarConcluido,
  marcarFalhou,
  obterRunLocal,
  reivindicarExecucao,
  reservarRetomada,
  reservarRun,
  solicitarPausaLivro,
} from '../src/inngest/runs'
import { pastaTemp } from './helpers/tmp'

type Invocacao = { id: string; data: Record<string, any> }
type Desfecho = 'concluir' | { falhar: string } | 'cancelar'

const FORMATO = 'O auditor respondeu fora do formato duas vezes (chamada-estruturada).'

function handlerDoLivro() {
  let handler: ((ctx: unknown) => Promise<unknown>) | undefined
  criarFuncaoLivro(
    {
      createFunction: (_config: unknown, fn: (ctx: unknown) => Promise<unknown>) => {
        handler = fn
        return {}
      },
    },
    { capitulo: {}, revisaoDeAto: {} },
  )
  return handler!
}

/** `roteiro[n]` é o que a n-ésima invocação da sub-run faz; passada do fim do roteiro, conclui. */
async function rodar(
  sessaoId: string,
  livro: string,
  roteiro: Desfecho[],
  aoDormir?: (id: string, sub: string) => Promise<void>,
) {
  const invocacoes: Invocacao[] = []
  const sonos: string[] = []
  const step = {
    run: async <T>(_id: string, fn: () => Promise<T> | T) => fn(),
    sendEvent: async () => ({ ids: [] }),
    sleep: async (id: string) => {
      sonos.push(id)
      if (aoDormir) await aoDormir(id, invocacoes.at(-1)!.data.sessaoId as string)
    },
    invoke: async (id: string, opts: { data: Record<string, any> }) => {
      const n = invocacoes.length
      invocacoes.push({ id, data: opts.data })
      const sub = opts.data.sessaoId as string
      const inngestId = `inngest-${n}`
      await reivindicarExecucao(sub, inngestId)
      const desfecho = roteiro[n] ?? 'concluir'
      if (desfecho === 'concluir') {
        await solicitarPausaLivro(livro) // a esteira para depois deste capítulo; o teste não vai até o fechamento
        await marcarConcluido(sub, 'concluido', { resultado: { decisao: 'aceito', avisos: [] } }, inngestId)
      } else if (desfecho === 'cancelar') {
        const banco = await prepararTabelaRuns()
        await banco.execute({ sql: `UPDATE plot_runs SET estado = 'cancelado' WHERE sessao_id = ?`, args: [sub] })
      } else {
        await marcarFalhou(sub, desfecho.falhar, inngestId)
        throw new Error(desfecho.falhar)
      }
      return {}
    },
  }
  let retorno: unknown
  let erro: Error | undefined
  try {
    retorno = await handlerDoLivro()({ event: { data: { sessaoId, livro } }, step, runId: `run-${sessaoId}` })
  } catch (e) {
    erro = e as Error
  }
  return { retorno, erro, invocacoes, sonos }
}

async function criarLivroDeUmCapitulo(livros: string, nome: string) {
  const pasta = join(livros, nome)
  const escrever = async (rel: string, texto: string) => {
    await mkdir(dirname(join(pasta, rel)), { recursive: true })
    await writeFile(join(pasta, rel), texto)
  }
  await escrever(
    'livro.json',
    JSON.stringify({
      language: 'pt-BR',
      chapters: [
        {
          id: 'P01',
          order: 1,
          title: 'Capítulo 01 (P01)',
          wordRange: { min: 3000, max: 3400 },
          plan: [{ path: 'planejamento/MAPA-DE-CAPITULOS.md', section: '### Capítulo 01 (P01)' }],
          voiceRefs: [{ path: 'VOZ.md' }],
          outputPath: 'manuscrito/capitulo-01.md',
        },
      ],
    }),
  )
  await escrever('VOZ.md', '# Voz\n')
  await escrever('CANON.md', '# Canon\n')
  await escrever('planejamento/MAPA-DE-CAPITULOS.md', '### Capítulo 01 (P01)\n- Um.\n')
  execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: pasta })
  execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@l', 'add', '-A'], { cwd: pasta })
  execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@l', 'commit', '-q', '-m', 'base'], { cwd: pasta })
}

async function novaEsteira(livros: string, nome: string) {
  await criarLivroDeUmCapitulo(livros, nome)
  const payload = {
    livro: nome,
    fase: 'executando',
    avisos: [],
    capitulosAceitos: [],
    capitulosRestantes: ['P01'],
    atosRevisados: [],
    filaRevisoesAto: [],
    riscosEGostos: [],
  }
  return reservarRun({ tipo: 'livro', livro: nome, payload })
}

let livros = ''
beforeEach(async () => {
  const raiz = await pastaTemp('livro-retomada-auto')
  livros = join(raiz, 'livros')
  process.env.PLOT_LIVROS_DIR = livros
  process.env.PLOT_DADOS_DIR = join(raiz, 'dados')
})
afterEach(() => {
  delete process.env.PLOT_LIVROS_DIR
  delete process.env.PLOT_DADOS_DIR
})

describe('retomada automática de sub-run pela esteira do livro', () => {
  it('sub-run que falha uma vez por formato é retomada depois da espera e a esteira segue', async () => {
    const run = await novaEsteira(livros, 'auto-a')
    const { retorno, erro, invocacoes, sonos } = await rodar(run.sessaoId, 'auto-a', [{ falhar: FORMATO }, 'concluir'])
    expect(erro).toBeUndefined()
    expect(retorno).toMatchObject({ estado: 'pausado' })
    expect(invocacoes).toHaveLength(2)
    expect(invocacoes[0]!.data.origem).toBeUndefined()
    expect(invocacoes[1]!.data.origem).toBe('retomar')
    expect(invocacoes[1]!.data.sessaoId).toBe(invocacoes[0]!.data.sessaoId)
    expect(invocacoes[1]!.id).not.toBe(invocacoes[0]!.id)
    expect(sonos).toHaveLength(1)
    const livro = await obterRunLocal(run.sessaoId)
    const avisos = (livro?.payload as PayloadLivro).retomadasAutomaticas ?? []
    expect(avisos).toHaveLength(1)
    expect(avisos[0]).toMatchObject({ subrun: invocacoes[0]!.data.sessaoId })
    expect(avisos[0]!.motivo).toContain('fora do formato')
    expect(Number.isNaN(Date.parse(avisos[0]!.quando))).toBe(false)
    expect((livro?.payload as PayloadLivro).capitulosAceitos).toEqual(['P01'])
  })

  it('falhando de novo depois de 2 retomadas, a esteira falha dizendo que já tentou', async () => {
    const run = await novaEsteira(livros, 'auto-b')
    const { erro, invocacoes, sonos } = await rodar(run.sessaoId, 'auto-b', [{ falhar: FORMATO }, { falhar: FORMATO }, { falhar: FORMATO }])
    expect(erro?.message).toMatch(/terminou em "falhou".*fora do formato/)
    expect(erro?.message).toContain('já tentou retomá-la 2 vezes')
    expect(invocacoes).toHaveLength(3)
    expect(sonos).toHaveLength(2)
    const livro = await obterRunLocal(run.sessaoId)
    expect((livro?.payload as PayloadLivro).retomadasAutomaticas).toHaveLength(2)
  })

  it('sub-run cancelada não é retomada', async () => {
    const run = await novaEsteira(livros, 'auto-c')
    const { erro, invocacoes, sonos } = await rodar(run.sessaoId, 'auto-c', ['cancelar'])
    expect(erro?.message).toContain('terminou em "cancelado"')
    expect(invocacoes).toHaveLength(1)
    expect(sonos).toHaveLength(0)
  })

  it.each([
    ['account_on_hold', 'claude terminou com error: account_on_hold'],
    ['autenticacao', 'authentication_failed: login required'],
    ['cota', 'Cota da CLI claude esgotada (HTTP 429) depois de 3 espera(s)'],
  ])('erro de %s nao e retomado sozinho', async (_nome, mensagem) => {
    const run = await novaEsteira(livros, `auto-d-${_nome}`)
    const { erro, invocacoes, sonos } = await rodar(run.sessaoId, `auto-d-${_nome}`, [{ falhar: mensagem }])
    expect(erro?.message).toContain(mensagem)
    expect(erro?.message).not.toContain('já tentou')
    expect(invocacoes).toHaveLength(1)
    expect(sonos).toHaveLength(0)
  })

  it('CLI marcada como indisponível em plot_indisponibilidade impede a retomada, mesmo com erro de texto neutro', async () => {
    await marcar('claude', 'account_on_hold', 403)
    const run = await novaEsteira(livros, 'auto-e')
    const { erro, invocacoes, sonos } = await rodar(run.sessaoId, 'auto-e', [{ falhar: FORMATO }])
    expect(erro?.message).toContain('terminou em "falhou"')
    expect(invocacoes).toHaveLength(1)
    expect(sonos).toHaveLength(0)
  })
  it('sub-run retomada à mão durante a espera: a esteira espera o fim dela e segue sem invocá-la de novo', async () => {
    const run = await novaEsteira(livros, 'auto-f')
    const { retorno, erro, invocacoes, sonos } = await rodar(run.sessaoId, 'auto-f', [{ falhar: FORMATO }], async (id, sub) => {
      if (id.startsWith(`espera-retomada-${sub}`)) {
        // POST /plot/runs/<id>/retomar no meio da espera: a sub-run volta a rodar fora da esteira
        await reservarRetomada(sub)
        await reivindicarExecucao(sub, 'manual')
      } else if (id.startsWith('espera-retomada-de-fora')) {
        await solicitarPausaLivro('auto-f')
        await marcarConcluido(sub, 'concluido', { resultado: { decisao: 'aceito', avisos: [] } }, 'manual')
      }
    })
    expect(erro).toBeUndefined()
    expect(retorno).toMatchObject({ estado: 'pausado' })
    expect(invocacoes).toHaveLength(1)
    expect(sonos).toHaveLength(2)
    expect(sonos[1]).toMatch(/^espera-retomada-de-fora-/)
    const livro = await obterRunLocal(run.sessaoId)
    expect((livro?.payload as PayloadLivro).capitulosAceitos).toEqual(['P01'])
  })

  it('sub-run retomada e concluída à mão durante a espera: a esteira lê o desfecho e segue', async () => {
    const run = await novaEsteira(livros, 'auto-g')
    const { retorno, erro, invocacoes, sonos } = await rodar(run.sessaoId, 'auto-g', [{ falhar: FORMATO }], async (_id, sub) => {
      await reservarRetomada(sub)
      await reivindicarExecucao(sub, 'manual')
      await solicitarPausaLivro('auto-g')
      await marcarConcluido(sub, 'concluido', { resultado: { decisao: 'aceito', avisos: [] } }, 'manual')
    })
    expect(erro).toBeUndefined()
    expect(retorno).toMatchObject({ estado: 'pausado' })
    expect(invocacoes).toHaveLength(1)
    expect(sonos).toHaveLength(1)
    const livro = await obterRunLocal(run.sessaoId)
    expect((livro?.payload as PayloadLivro).capitulosAceitos).toEqual(['P01'])
  })
})
