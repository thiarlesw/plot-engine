// Despacho do orquestrador do livro, sem servidor Inngest: o handler roda com um `step` falso que executa cada step na
// hora e guarda os eventos enviados. Achados 3 e 4 da auditoria contra o Bun (06/12/2026).
import { execFileSync } from 'node:child_process'
import { mkdir, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { criarFuncaoLivro } from '../src/inngest/livro'
import { reservarRun } from '../src/inngest/runs'
import { pastaTemp } from './helpers/tmp'

type Evento = { name: string; data: Record<string, unknown> }

/** Handler da função `livro`, capturado de um `createFunction` falso. */
function handlerDoLivro() {
  let handler: ((ctx: unknown) => Promise<unknown>) | undefined
  criarFuncaoLivro({
    createFunction: (_config: unknown, fn: (ctx: unknown) => Promise<unknown>) => {
      handler = fn
      return {}
    },
  })
  return handler!
}

async function rodarLivro(sessaoId: string, livro: string) {
  const enviados: Evento[] = []
  const step = {
    run: async <T>(_id: string, fn: () => Promise<T> | T) => fn(),
    sendEvent: async (_id: string, evento: Evento) => {
      enviados.push(evento)
      return { ids: [`evento-${enviados.length}`] }
    },
  }
  const retorno = await handlerDoLivro()({ event: { data: { sessaoId, livro } }, step, runId: `run-${sessaoId}` })
  return { retorno, enviados }
}

/** Livro de dois capítulos no formato do livro real: `outputPath` em `manuscrito/capitulo-NN.md`. */
async function criarLivroReal(livros: string, nome: string, opcoes: { atos?: unknown[] } = {}) {
  const pasta = join(livros, nome)
  const escrever = async (rel: string, texto: string) => {
    await mkdir(dirname(join(pasta, rel)), { recursive: true })
    await writeFile(join(pasta, rel), texto)
  }
  const capitulo = (n: number) => ({
    id: `P0${n}`,
    order: n,
    title: `Capítulo 0${n} (P0${n})`,
    wordRange: { min: 3000, max: 3400 },
    plan: [{ path: 'planejamento/MAPA-DE-CAPITULOS.md', section: `### Capítulo 0${n} (P0${n})` }],
    voiceRefs: [{ path: 'VOZ.md' }],
    outputPath: `manuscrito/capitulo-0${n}.md`,
  })
  await escrever('livro.json', JSON.stringify({ language: 'pt-BR', chapters: [capitulo(1), capitulo(2)], ...(opcoes.atos ? { atos: opcoes.atos } : {}) }))
  await escrever('VOZ.md', '# Voz\n')
  await escrever('CANON.md', '# Canon\n')
  await escrever('planejamento/MAPA-DE-CAPITULOS.md', '### Capítulo 01 (P01)\n- Um.\n\n### Capítulo 02 (P02)\n- Dois.\n')
  execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: pasta })
  execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@l', 'add', '-A'], { cwd: pasta })
  execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@l', 'commit', '-q', '-m', 'base'], { cwd: pasta })
  return { pasta, escrever }
}

const payloadExecutando = (livro: string, extra: Record<string, unknown>) => ({
  livro,
  fase: 'executando',
  avisos: [],
  capitulosAceitos: [],
  capitulosRestantes: ['P01', 'P02'],
  atosRevisados: [],
  filaRevisoesAto: [],
  riscosEGostos: [],
  ...extra,
})

let livros = ''
beforeEach(async () => {
  const raiz = await pastaTemp('livro-despacho')
  livros = join(raiz, 'livros')
  process.env.PLOT_LIVROS_DIR = livros
  process.env.PLOT_DADOS_DIR = join(raiz, 'dados')
})
afterEach(() => {
  delete process.env.PLOT_LIVROS_DIR
  delete process.env.PLOT_DADOS_DIR
})

describe('despacho do orquestrador do livro', () => {
  // Achado 4: livro.ts testava `manuscrito/${capAlvo}.md`; o livro real grava em `manuscrito/capitulo-01.md`. Na retomada,
  // o capítulo que ganhou manuscrito fora da esteira voltava ao escritor e era sobrescrito ao aceitar.
  it('pula o capítulo que já tem manuscrito no outputPath do livro.json', async () => {
    const livro = await criarLivroReal(livros, 'real-a')
    await livro.escrever('manuscrito/capitulo-01.md', 'Texto aceito do P01.\n')
    const run = await reservarRun({ tipo: 'livro', livro: 'real-a', payload: payloadExecutando('real-a', {}) })
    const { enviados } = await rodarLivro(run.sessaoId, 'real-a')
    expect(enviados).toHaveLength(1)
    expect(enviados[0]!.data.capitulo).toBe('P02')
  })

  // Achado 3: o capítulo e a revisão de ato avisam o livro antes de encerrar a própria run, e o livro despachava a
  // sub-run sem chaveSingleton. Com o singleton padrão (o livro, mode skip), a sub-run nova era SKIPPED e a reserva
  // ficava presa. Cada despacho leva uma chave própria da sub-run.
  it('despacha o capítulo com chaveSingleton própria da sub-run', async () => {
    await criarLivroReal(livros, 'real-b')
    const run = await reservarRun({ tipo: 'livro', livro: 'real-b', payload: payloadExecutando('real-b', {}) })
    const { retorno, enviados } = await rodarLivro(run.sessaoId, 'real-b')
    const subrunId = (retorno as { subrunId: string }).subrunId
    expect(enviados[0]!.name).toBe('plot/capitulo.executar')
    expect(enviados[0]!.data.chaveSingleton).toBe(`real-b:${subrunId}`)
  })

  it('despacha a revisão de ato com chaveSingleton própria da sub-run', async () => {
    await criarLivroReal(livros, 'real-c', { atos: [{ id: 'ato1', ultimoCapitulo: 'P01' }] })
    const run = await reservarRun({ tipo: 'livro', livro: 'real-c', payload: payloadExecutando('real-c', { filaRevisoesAto: ['ato1'] }) })
    const { retorno, enviados } = await rodarLivro(run.sessaoId, 'real-c')
    const subrunId = (retorno as { subrunId: string }).subrunId
    expect(enviados[0]!.name).toBe('plot/revisao-de-ato.executar')
    expect(enviados[0]!.data.chaveSingleton).toBe(`revisao-de-ato:real-c:${subrunId}`)
  })
})
