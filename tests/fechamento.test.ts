// Testes unitários do fechamento do livro (src/livro/fechamento.ts):
// compilação na ordem de order, relatório final com as 5 seções de decisão do autor,
// bloqueios antes de gravar, idempotência de commit, segurança de git hook e nomes reservados.
import { execFileSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { chmod, mkdir, readFile, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  ARQUIVO_LIVRO_COMPLETO,
  ARQUIVO_RELATORIO_FINAL,
  FechamentoBloqueadoError,
  fecharLivro,
} from '../src/livro/fechamento'
import {
  gravarFatosNovos,
  gravarOpcionaisEmAberto,
  gravarParecer,
  gravarParecerDeAto,
  lerLivro,
  marcarAtoRevisado,
  pastaDoLivro,
  promover,
} from '../src/livro/livro'
import { secaoDimensoes } from './helpers/dimensoes'
import { pastaTemp } from './helpers/tmp'

const LIVRO = 'livro-fechamento'

afterEach(() => {
  delete process.env.PLOT_LIVROS_DIR
})

function textoComPalavras(prefixo: string, quantidade: number, extra = ''): string {
  const palavras = Array.from({ length: quantidade }, (_, i) => `p${i + 1}`)
  return `${prefixo} ${palavras.join(' ')}${extra ? ` ${extra}` : ''}.`
}

async function criarLivroParaFechamento(opcoes: {
  embaralhar?: boolean
  semGit?: boolean
  capitulos?: Array<{ id: string; order: number; title: string; outputPath: string; min: number; max: number; texto?: string }>
  atos?: Array<{ id: string; titulo: string; ultimoCapitulo: string }>
} = {}) {
  const raiz = await pastaTemp('fechamento')
  const livrosDir = join(raiz, 'livros')
  process.env.PLOT_LIVROS_DIR = livrosDir
  const pasta = join(livrosDir, LIVRO)

  const escrever = async (rel: string, conteudo: string) => {
    await mkdir(dirname(join(pasta, rel)), { recursive: true })
    await writeFile(join(pasta, rel), conteudo)
  }

  const caps = opcoes.capitulos ?? [
    { id: 'P01', order: 1, title: 'Primeiro Capítulo', outputPath: 'manuscrito/capitulo-01.md', min: 10, max: 30, texto: textoComPalavras('Início do primeiro capítulo', 15, 'trecho opcional mantido') },
    { id: 'P02', order: 2, title: 'Segundo Capítulo', outputPath: 'manuscrito/capitulo-02.md', min: 10, max: 20, texto: `## Título Próprio P02\n\n${textoComPalavras('Corpo do segundo capítulo', 25, 'trecho repetido')}` },
    { id: 'P03', order: 3, title: 'Terceiro Capítulo', outputPath: 'manuscrito/capitulo-03.md', min: 20, max: 40, texto: textoComPalavras('Terceiro capítulo curto', 10, 'fato inédito em cena') },
  ]
  const listaJson = opcoes.embaralhar ? [...caps].reverse() : caps
  const atos = opcoes.atos ?? [{ id: 'ato1', titulo: 'Ato Único', ultimoCapitulo: caps[caps.length - 1]!.id }]

  await escrever(
    'livro.json',
    JSON.stringify({
      language: 'pt-BR',
      atos,
      chapters: listaJson.map((c) => ({
        id: c.id,
        order: c.order,
        title: c.title,
        pov: 'Remi',
        wordRange: { min: c.min, max: c.max },
        plan: [{ path: 'planejamento/MAPA.md', section: `### ${c.id}` }],
        voiceRefs: [{ path: 'VOZ.md' }],
        outputPath: c.outputPath,
      })),
    }),
  )
  await escrever('VOZ.md', '# Voz\n\nDireta.\n')
  await escrever('CANON.md', '# Canon\n\nBase do mundo.\n')
  await escrever('planejamento/MAPA.md', `# Mapa\n\n${caps.map((c) => `### ${c.id}\n\nPlano de ${c.id}.`).join('\n\n')}\n`)

  const git = (...args: string[]) =>
    execFileSync('git', ['-c', 'user.name=teste', '-c', 'user.email=teste@localhost', ...args], { cwd: pasta, stdio: 'pipe' }).toString().trim()

  if (!opcoes.semGit) {
    git('init', '-q', '-b', 'main')
    git('add', '-A')
    git('commit', '-q', '-m', 'base')
  }

  return { raiz, pasta, caps, atos, git, escrever }
}

describe('fecharLivro', () => {
  it('compila manuscrito na ordem de order, junta as 5 seções no RELATORIO-FINAL.md e é idempotente', async () => {
    const { pasta, caps, git } = await criarLivroParaFechamento({ embaralhar: true })

    for (const cap of caps) {
      await promover(
        LIVRO,
        cap.id,
        cap.texto!,
        {
          summary: `Resumo ${cap.id}`,
          facts: [
            {
              id: `F-${cap.id}`,
              statement: `Fato de ${cap.id}`,
              status: 'active',
              quote: cap.texto!.split(/\s+/u).slice(0, 4).join(' '),
              ...(cap.id === 'P03' ? { foraDoCanon: true } : {}),
            },
          ],
          openThreads: cap.id === 'P01' ? [{ id: 'T-01', description: 'Chave da doca', status: 'open', evidence: 'Início do primeiro capítulo' }] : [],
          commitments: cap.id === 'P01' ? [{ id: 'A-P01-1', quem: 'Remi', oque: 'Abrir o portão', quando: 'ao amanhecer', onde: 'doca norte', quote: 'Início do primeiro capítulo', status: 'open' }] : [],
        },
        [],
      )
    }

    await gravarFatosNovos(LIVRO, 'P03', {
      summary: 'r',
      facts: [{ id: 'F-P03-NOVO', statement: 'A ponte velha fechou no inverno.', status: 'active', quote: 'fato inédito em cena', foraDoCanon: true }],
      openThreads: [],
    })

    const parecerP01 = await gravarParecer(LIVRO, 'P01', 0, {
      findings: [
        {
          id: 'O1',
          severity: 'optional',
          basis: 'initial',
          evidence: { kind: 'candidate', quote: 'trecho opcional mantido' },
          issue: 'Poderia condensar a abertura.',
          instruction: 'Cortar dois adjetivos.',
        },
      ],
    })
    await gravarOpcionaisEmAberto(LIVRO, 'P01', caps[0]!.texto!, [parecerP01])

    const parecerAto1 = [
      '## Veredito',
      'Ato consistente, com risco menor.',
      '',
      '## Macro',
      'Funciona.',
      '',
      secaoDimensoes('Início do primeiro capítulo', 'realized'),
      '## Micro',
      '- **Capítulo:** P02',
      '- **Trecho:** "trecho repetido"',
      '- **Problema:** repete imagem já usada antes',
      '- **Gravidade:** risco',
      '- **Sugestão:** trocar por outro detalhe',
      '',
      '- **Capítulo:** P01',
      '- **Trecho:** "trecho opcional mantido"',
      '- **Problema:** preferência de ritmo',
      '- **Gravidade:** gosto',
      '- **Sugestão:** enxugar a frase',
    ].join('\n')
    await gravarParecerDeAto(LIVRO, 'ato1', parecerAto1, 'ato1')
    await marcarAtoRevisado(LIVRO, 'ato1', { voltas: 1, parecer: 'pareceres/atos/ato1.md', capitulosCorrigidos: [] })

    const parecerLivro = [
      '## Veredito',
      'Livro completo com uma dimensão subdesenvolvida.',
      '',
      '## Macro',
      'Fechamento forte.',
      '',
      secaoDimensoes('Corpo do segundo capítulo', 'underdeveloped').replace(
        '### voice\nunderdeveloped. A passagem sustenta a dimensão no recorte.',
        '### voice\nrealized. Voz firme.',
      ),
      '## Micro',
      'Nenhum achado.',
    ].join('\n')
    await gravarParecerDeAto(LIVRO, 'livro', parecerLivro, 'livro inteiro')
    await marcarAtoRevisado(LIVRO, 'livro', { voltas: 1, parecer: 'pareceres/atos/livro.md', capitulosCorrigidos: [] })

    const opcoesFechamento = {
      riscosEGostos: [
        // Duplicado do que já está no parecer de ato1: não deve duplicar no relatório.
        { indice: 1, capitulo: 'P02', trecho: 'trecho repetido', problema: 'repete imagem já usada antes', gravidade: 'risco' as const, sugestao: 'trocar por outro detalhe' },
      ],
      avisos: [
        'Capítulo P02: extensão acima do máximo nominal.',
        'Capítulo P01: 1 achado(s) opcional(is) do auditor ficaram no texto aceito (pareceres/P01/opcionais-em-aberto.md).',
        'Aviso operacional da esteira.',
      ],
    }
    const resultado = await fecharLivro(LIVRO, opcoesFechamento)

    expect(resultado.arquivoLivroCompleto).toBe(ARQUIVO_LIVRO_COMPLETO)
    expect(resultado.arquivoRelatorioFinal).toBe(ARQUIVO_RELATORIO_FINAL)
    expect(resultado.totalCapitulos).toBe(3)
    expect(resultado.capitulos.map((c) => c.id)).toEqual(['P01', 'P02', 'P03'])
    expect(resultado.totalRiscosEGostos).toBe(2)
    expect(resultado.totalCapitulosComOpcionais).toBe(1)
    expect(resultado.temFatosNovos).toBe(true)
    expect(resultado.totalAvisosExtensao).toBe(2)
    expect(resultado.totalDimensoesSubdesenvolvidas).toBe(6)

    const livroCompleto = await readFile(join(pasta, ARQUIVO_LIVRO_COMPLETO), 'utf-8')
    const idxP01 = livroCompleto.indexOf('## Primeiro Capítulo')
    const idxP02 = livroCompleto.indexOf('## Título Próprio P02')
    const idxP03 = livroCompleto.indexOf('## Terceiro Capítulo')
    expect(idxP01).toBeGreaterThan(0)
    expect(idxP02).toBeGreaterThan(idxP01)
    expect(idxP03).toBeGreaterThan(idxP02)
    // Capítulo que já tinha título ## não ganha cabeçalho duplicado.
    expect(livroCompleto).not.toContain('## Segundo Capítulo')

    const relatorio = await readFile(join(pasta, ARQUIVO_RELATORIO_FINAL), 'utf-8')
    expect(relatorio).toContain('## Riscos e gostos das revisões de ato e do livro')
    expect(relatorio).toContain('[risco] P02 (ato ato1)')
    expect(relatorio).toContain('[gosto] P01 (ato ato1)')
    expect(relatorio.match(/repete imagem já usada antes/g)).toHaveLength(1)
    expect(relatorio).toContain('## Opcionais em aberto')
    expect(relatorio).toContain('#### O1 (rodada-00)')
    expect(relatorio).toContain('Poderia condensar a abertura.')
    expect(relatorio).toContain('## Fatos novos fora do CANON')
    expect(relatorio).toContain('A ponte velha fechou no inverno.')
    expect(relatorio).toContain('## Avisos de extensão')
    expect(relatorio).toContain('Capítulo P02:')
    expect(relatorio).toContain('acima do máximo nominal')
    expect(relatorio).toContain('Capítulo P03:')
    expect(relatorio).toContain('abaixo do mínimo nominal')
    expect(relatorio).toContain('## Dimensões subdesenvolvidas')
    expect(relatorio).toContain('**creative_quality** (livro inteiro')
    expect(relatorio).toContain('## Outros avisos da esteira')
    expect(relatorio).toContain('Aviso operacional da esteira.')
    expect(relatorio).toContain('**T-01**')
    expect(relatorio).toContain('**A-P01-1**')

    expect(git('log', '--oneline', '-1')).toContain(`Fecha o livro ${LIVRO}`)
    const commitsAntes = git('rev-list', '--count', 'HEAD')

    // Segunda chamada com as mesmas entradas é idempotente: mesmo commit, sem commit extra.
    const repetido = await fecharLivro(LIVRO, opcoesFechamento)
    expect(repetido.commit).toBe(resultado.commit)
    expect(git('rev-list', '--count', 'HEAD')).toBe(commitsAntes)
  })

  it('gera relatório limpo quando não há pendências, fatos novos, opcionais nem dimensões subdesenvolvidas', async () => {
    const caps = [
      { id: 'P01', order: 1, title: 'Cap 1', outputPath: 'manuscrito/c1.md', min: 5, max: 30, texto: textoComPalavras('Um', 10) },
      { id: 'P02', order: 2, title: 'Cap 2', outputPath: 'manuscrito/c2.md', min: 5, max: 30, texto: textoComPalavras('Dois', 10) },
    ]
    const { pasta } = await criarLivroParaFechamento({ capitulos: caps, atos: [] })
    for (const c of caps) {
      await promover(LIVRO, c.id, c.texto, { summary: c.id, facts: [], openThreads: [] }, [])
    }
    await gravarParecerDeAto(
      LIVRO,
      'livro',
      `## Veredito\nLimpo.\n\n## Macro\nOk.\n\n${secaoDimensoes('Um p1 p2', 'realized')}\n## Micro\nNenhum achado.\n`,
      'livro',
    )
    await marcarAtoRevisado(LIVRO, 'livro', { voltas: 1, capitulosCorrigidos: [] })

    const res = await fecharLivro(LIVRO)
    expect(res.totalRiscosEGostos).toBe(0)
    expect(res.totalCapitulosComOpcionais).toBe(0)
    expect(res.temFatosNovos).toBe(false)
    expect(res.totalAvisosExtensao).toBe(0)
    expect(res.totalDimensoesSubdesenvolvidas).toBe(0)

    const relatorio = await readFile(join(pasta, ARQUIVO_RELATORIO_FINAL), 'utf-8')
    expect(relatorio).toContain('Nenhum item de risco ou gosto registrado nas revisões.')
    expect(relatorio).toContain('Nenhum achado opcional em aberto.')
    expect(relatorio).toContain('Nenhum fato novo fora do CANON registrado.')
    expect(relatorio).toContain('Todos os capítulos ficaram dentro da faixa nominal de palavras.')
    expect(relatorio).toContain('Nenhuma dimensão subdesenvolvida nos pareceres finais de ato e do livro.')
  })

  it('bloqueia sem gravar arquivos quando falta manuscrito, revisão de ato/livro, git ou continuidade válida', async () => {
    const { pasta, caps, escrever } = await criarLivroParaFechamento()
    await promover(LIVRO, 'P01', caps[0]!.texto!, { summary: 'p1', facts: [], openThreads: [] }, [])
    await escrever('manuscrito/capitulo-03.md', '   \n')

    await expect(fecharLivro(LIVRO)).rejects.toBeInstanceOf(FechamentoBloqueadoError)

    try {
      await fecharLivro(LIVRO)
    } catch (erro) {
      const e = erro as FechamentoBloqueadoError
      expect(e.bloqueios.join('\n')).toContain('Capítulo P02 não foi aceito')
      expect(e.bloqueios.join('\n')).toContain('Capítulo P03 está vazio')
      expect(e.bloqueios.join('\n')).toContain('Revisão do ato "ato1" não foi concluída')
      expect(e.bloqueios.join('\n')).toContain('Revisão final do livro inteiro não foi concluída')
    }

    expect(existsSync(join(pasta, ARQUIVO_LIVRO_COMPLETO))).toBe(false)
    expect(existsSync(join(pasta, ARQUIVO_RELATORIO_FINAL))).toBe(false)

    // Continuidade corrompida (transição inválida) também bloqueia.
    await escrever('manuscrito/capitulo-02.md', caps[1]!.texto!)
    await escrever('manuscrito/capitulo-03.md', caps[2]!.texto!)
    await marcarAtoRevisado(LIVRO, 'ato1', { voltas: 1, capitulosCorrigidos: [] })
    await marcarAtoRevisado(LIVRO, 'livro', { voltas: 1, capitulosCorrigidos: [] })
    await escrever(
      'continuidade.json',
      JSON.stringify({
        versao: 1,
        capitulos: [
          {
            chapterId: 'P01',
            order: 1,
            continuity: { summary: 'x', facts: [{ id: 'F-INEX', statement: 'x', status: 'superseded', quote: 'Início' }], openThreads: [] },
          },
        ],
      }),
    )
    await expect(fecharLivro(LIVRO)).rejects.toThrow(/Continuidade inválida/)
  })

  it('bloqueia pasta sem git e recusa hooks pre-commit do livro e outputPath reservado', async () => {
    const semGit = await criarLivroParaFechamento({ semGit: true, atos: [] })
    await expect(fecharLivro(LIVRO)).rejects.toThrow(/não é um repositório git/)
    expect(existsSync(join(semGit.pasta, ARQUIVO_LIVRO_COMPLETO))).toBe(false)

    const comGit = await criarLivroParaFechamento({
      capitulos: [{ id: 'P01', order: 1, title: 'Único', outputPath: 'manuscrito/capitulo-01.md', min: 1, max: 30, texto: textoComPalavras('Ok', 5) }],
      atos: [],
    })
    await promover(LIVRO, 'P01', comGit.caps[0]!.texto!, { summary: 'ok', facts: [], openThreads: [] }, [])
    await marcarAtoRevisado(LIVRO, 'livro', { voltas: 1, capitulosCorrigidos: [] })

    const marca = join(comGit.raiz, 'hook-fechamento')
    await mkdir(join(comGit.pasta, '.git', 'hooks'), { recursive: true })
    await writeFile(join(comGit.pasta, '.git', 'hooks', 'pre-commit'), `#!/bin/sh\ntouch '${marca}'\n`)
    await chmod(join(comGit.pasta, '.git', 'hooks', 'pre-commit'), 0o755)

    await fecharLivro(LIVRO)
    expect(existsSync(marca)).toBe(false)

    // outputPath reservado no livro.json é recusado pelo schema.
    for (const reservado of [ARQUIVO_LIVRO_COMPLETO, ARQUIVO_RELATORIO_FINAL]) {
      const bruto = JSON.parse(await readFile(join(comGit.pasta, 'livro.json'), 'utf-8'))
      bruto.chapters[0].outputPath = reservado
      await writeFile(join(comGit.pasta, 'livro.json'), JSON.stringify(bruto))
      await expect(lerLivro(LIVRO)).rejects.toThrow(/controla/)
    }
  })
})
