// Fase 2 (livro inteiro): testes unitários de parecer limpo, parser estruturado de ## Micro,
// agrupamento por capítulo/gravidade e trava de continuidade global em promoverCorrecaoDeAto.
import { execFileSync } from 'node:child_process'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { ARQUIVO_DE_CONTINUIDADE, lerContinuidade, promoverCorrecaoDeAto } from '../src/livro/livro'
import {
  agruparAchadosPorCapitulo,
  conferirParecerDeAto,
  extrairAchadosDeAto,
  resumirAchadosNaoAplicados,
} from '../src/livro/parecer-de-ato'
import { pastaTemp } from './helpers/tmp'

afterEach(() => {
  delete process.env.PLOT_LIVROS_DIR
  delete process.env.PLOT_DADOS_DIR
})

describe('parecer limpo e parser estruturado de ## Micro', () => {
  it('conferirParecerDeAto aceita ## Micro com "Nenhum achado." e recusa parecer sem ## Micro nem trechos', () => {
    const limpo = '## Veredito\n\nO livro se sustenta.\n\n## Macro\n\nSem lacunas.\n\n## Micro\n\nNenhum achado.\n\n## O que funciona e deve ser preservado\n\nTudo.'
    expect(conferirParecerDeAto(limpo, ['Texto do capítulo 1.'])).toEqual({ erros: [], citados: 0, conferidos: 0 })

    const semMicro = '## Veredito\n\nO livro se sustenta.\n'
    expect(conferirParecerDeAto(semMicro, ['Texto do capítulo 1.']).erros[0]).toContain('não cita nenhum trecho')
  })

  it('extrairAchadosDeAto lê múltiplos achados, valida capítulo e gravidade e separa erros de risco/gosto', () => {
    const parecer = [
      '## Veredito',
      'Precisa de ajustes.',
      '',
      '## Micro',
      '',
      '### P02',
      '- **Capítulo:** P02',
      '- **Trecho:** "Remi abriu a porta"',
      '- **Problema:** contradição com o cais',
      '- **Gravidade:** erro (continuidade)',
      '- **Sugestão:** troque por portão',
      '',
      '- **Capítulo:** P01',
      '- **Trecho:** "Lior riu baixo"',
      '- **Problema:** ritmo um pouco lento',
      '- **Gravidade:** risco',
      '- **Sugestão:** enxugue a frase',
      '',
      '- **Capítulo:** P02',
      '- **Trecho:** "choveu forte"',
      '- **Problema:** preferência de imagem',
      '- **Gravidade:** gosto',
      '- **Sugestão:** use garoa',
      '',
      '## Repetições entre capítulos',
      '| expressão | onde | vezes |',
    ].join('\n')

    const { achados, errosEstrutura } = extrairAchadosDeAto(parecer, { capitulosValidos: ['P01', 'P02'] })
    expect(errosEstrutura).toEqual([])
    expect(achados).toHaveLength(3)
    expect(achados[0]).toMatchObject({ indice: 1, capitulo: 'P02', gravidade: 'erro', trecho: 'Remi abriu a porta' })
    expect(achados[1]).toMatchObject({ indice: 2, capitulo: 'P01', gravidade: 'risco' })
    expect(achados[2]).toMatchObject({ indice: 3, capitulo: 'P02', gravidade: 'gosto' })

    const grupos = agruparAchadosPorCapitulo(achados, { ordemCapitulos: ['P01', 'P02'] })
    expect(grupos.map((g) => g.capitulo)).toEqual(['P02'])
    expect(grupos[0]!.achados.map((a) => a.indice)).toEqual([1])

    const preservados = resumirAchadosNaoAplicados(achados)
    expect(preservados.map((a) => `${a.capitulo}:${a.gravidade}`)).toEqual(['P01:risco', 'P02:gosto'])
  })

  it('extrairAchadosDeAto recusa capítulo fora do recorte e gravidade inválida', () => {
    const parecerRuim = [
      '## Micro',
      '- **Capítulo:** P99',
      '- **Trecho:** "qualquer"',
      '- **Problema:** erro',
      '- **Gravidade:** erro',
      '- **Capítulo:** P01',
      '- **Trecho:** "outro"',
      '- **Problema:** dúvida',
      '- **Gravidade:** media',
    ].join('\n')

    const res = extrairAchadosDeAto(parecerRuim, { capitulosValidos: ['P01', 'P02'] })
    expect(res.errosEstrutura).toHaveLength(2)
    expect(res.errosEstrutura[0]).toContain('P99')
    expect(res.errosEstrutura[1]).toContain('gravidade válida')
  })
})

describe('promoverCorrecaoDeAto', () => {
  it('recusa correção em P01 sem alterar o disco quando novo delta quebra continuidade já aceita em P02', async () => {
    const raiz = await pastaTemp('promover-ato-cont')
    const livros = join(raiz, 'livros')
    process.env.PLOT_LIVROS_DIR = livros
    const pasta = join(livros, 'livro-cont')
    const escrever = async (rel: string, texto: string) => {
      await mkdir(dirname(join(pasta, rel)), { recursive: true })
      await writeFile(join(pasta, rel), texto)
    }

    const cap = (n: number, id: string) => ({
      id,
      order: n,
      title: `Capítulo ${n}`,
      pov: 'Remi',
      wordRange: { min: 5, max: 200 },
      plan: [{ path: 'planejamento/MAPA.md', section: `### ${id}` }],
      voiceRefs: [{ path: 'VOZ.md' }],
      outputPath: `manuscrito/${id}.md`,
    })
    await escrever('livro.json', JSON.stringify({ language: 'pt-BR', chapters: [cap(1, 'P01'), cap(2, 'P02')] }))
    await escrever('VOZ.md', '# Voz\n')
    await escrever('CANON.md', '# Canon\n')
    await escrever('planejamento/MAPA.md', '### P01\nA\n\n### P02\nB\n')
    await escrever('manuscrito/P01.md', 'Texto original P01.\n')
    await escrever('manuscrito/P02.md', 'Texto original P02.\n')
    const continuidadeInicial = {
      versao: 1,
      capitulos: [
        {
          chapterId: 'P01',
          order: 1,
          continuity: {
            summary: 'P01',
            facts: [{ id: 'F-CHAVE', statement: 'Chave no bolso', status: 'active', quote: 'Texto original P01.' }],
            openThreads: [],
          },
        },
        {
          chapterId: 'P02',
          order: 2,
          continuity: {
            summary: 'P02',
            facts: [{ id: 'F-CHAVE', statement: 'Chave entregue', status: 'superseded', quote: 'Texto original P02.' }],
            openThreads: [],
          },
        },
      ],
    }
    await escrever(ARQUIVO_DE_CONTINUIDADE, JSON.stringify(continuidadeInicial, null, 2))

    const git = (...args: string[]) =>
      execFileSync('git', ['-c', 'user.name=teste', '-c', 'user.email=teste@localhost', ...args], { cwd: pasta, stdio: 'pipe' })
    git('init', '-q', '-b', 'main')
    git('add', '-A')
    git('commit', '-q', '-m', 'base')

    // Novo delta de P01 omite F-CHAVE -> P02 (que faz superseded de F-CHAVE) deve quebrar ANTES de gravar P01!
    await expect(
      promoverCorrecaoDeAto(
        'livro-cont',
        'ato1',
        'P01',
        'Texto editado P01.',
        { summary: 'P01 alterado', facts: [], openThreads: [] },
        [],
      ),
    ).rejects.toThrow(/P02.*F-CHAVE/)

    expect(await readFile(join(pasta, 'manuscrito/P01.md'), 'utf-8')).toBe('Texto original P01.\n')
    expect((await lerContinuidade('livro-cont'))[0]!.continuity.facts).toHaveLength(1)
  })
})
