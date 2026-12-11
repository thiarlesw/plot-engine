import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { lerBatidasDoLivro } from '../src/livro/batidas'
import { montarDossie } from '../src/livro/livro'
import { dossieParaAuditorFactual, dossieParaAuditorVoz, dossieParaEscritor } from '../src/livro/pedidos'
import { criarLivro, LIVRO } from './helpers/livro'
import { pastaTemp } from './helpers/tmp'

const originalLivrosDir = process.env.PLOT_LIVROS_DIR
const originalDadosDir = process.env.PLOT_DADOS_DIR

afterEach(() => {
  if (originalLivrosDir === undefined) delete process.env.PLOT_LIVROS_DIR
  else process.env.PLOT_LIVROS_DIR = originalLivrosDir
  if (originalDadosDir === undefined) delete process.env.PLOT_DADOS_DIR
  else process.env.PLOT_DADOS_DIR = originalDadosDir
})

describe('batidas pré-aprovadas do livro', () => {
  it('lerBatidasDoLivro lê planejamento/batidas/<CAP>.md e batidas somam ao plano por seção no escritor', async () => {
    const raiz = await pastaTemp('batidas-livro')
    process.env.PLOT_LIVROS_DIR = join(raiz, 'livros')
    process.env.PLOT_DADOS_DIR = join(raiz, 'dados')
    const { pasta } = await criarLivro(process.env.PLOT_LIVROS_DIR)
    await writeFile(join(pasta, 'planejamento', 'REGRAS-DO-LIVRO.md'), '# Regras\n\nREGRAS-INTEIRO-MANTIDO\n')
    await writeFile(join(pasta, 'planejamento', 'CENAS.md'), '# Cenas\n\n### Capítulo 02 (P02)\n\nCENAS-DO-P02-SUBSTITUIDO\n')
    const livroJson = JSON.parse(await readFile(join(pasta, 'livro.json'), 'utf-8')) as {
      chapters: Array<{ id: string; plan: Array<{ path: string; section?: string }> }>
    }
    const p02 = livroJson.chapters.find((c) => c.id === 'P02')!
    p02.plan.unshift({ path: 'planejamento/REGRAS-DO-LIVRO.md' })
    p02.plan.push({ path: 'planejamento/CENAS.md', section: '### Capítulo 02 (P02)' })
    await writeFile(join(pasta, 'livro.json'), JSON.stringify(livroJson))

    await mkdir(join(pasta, 'planejamento', 'batidas'), { recursive: true })
    const conteudo = [
      '# P02 — Batidas',
      '',
      '## Batidas',
      '',
      '1. **Chegada no galpão.** Remi encontra a lanterna apagada no chão.',
      '2. **Troca de chaves.** Lior devolve o molho sem encarar Remi.',
    ].join('\n')
    await writeFile(join(pasta, 'planejamento', 'batidas', 'P02.md'), conteudo)

    const lido = await lerBatidasDoLivro(LIVRO, 'P02')
    expect(lido).toEqual({
      caminho: 'planejamento/batidas/P02.md',
      markdown: conteudo,
    })

    const dossie = await montarDossie(LIVRO, 'P02')
    expect(dossie.texto).toContain('# Batidas do capítulo: planejamento/batidas/P02.md')
    expect(dossie.texto).toContain('1. **Chegada no galpão.**')
    const paraEscritor = dossieParaEscritor(dossie.texto)
    expect(paraEscritor).toContain('# Batidas do capítulo: planejamento/batidas/P02.md')
    expect(paraEscritor).toContain('REGRAS-INTEIRO-MANTIDO')
    // Batidas somam ao plano recortado do capítulo, não o substituem: sem o recorte, o escritor ia ao arquivo inteiro
    // e lia os capítulos futuros (auditoria do beta, 09/12/2026).
    expect(paraEscritor).toContain('PLANO-DE-P02')
    expect(paraEscritor).toContain('CENAS-DO-P02-SUBSTITUIDO')

    const paraFactual = dossieParaAuditorFactual(dossie.texto)
    expect(paraFactual).toContain('# Batidas do capítulo: planejamento/batidas/P02.md')
    expect(paraFactual).toContain('PLANO-DE-P02')
    expect(paraFactual).toContain('CENAS-DO-P02-SUBSTITUIDO')
    expect(dossieParaAuditorVoz(dossie.texto)).not.toContain('# Batidas do capítulo:')
  })

  it('beatsPath declarado manda: caminho customizado vale e o implícito é ignorado', async () => {
    const raiz = await pastaTemp('batidas-declaradas')
    process.env.PLOT_LIVROS_DIR = join(raiz, 'livros')
    process.env.PLOT_DADOS_DIR = join(raiz, 'dados')
    const { pasta } = await criarLivro(process.env.PLOT_LIVROS_DIR)
    await mkdir(join(pasta, 'notas/minhas'), { recursive: true })
    await writeFile(join(pasta, 'notas/minhas/batidas-p02.md'), 'BATIDAS-DECLARADAS-P02\n')
    await mkdir(join(pasta, 'planejamento/batidas'), { recursive: true })
    await writeFile(join(pasta, 'planejamento/batidas', 'P02.md'), 'BATIDAS-IMPLICITAS\n')
    const livroJson = JSON.parse(await readFile(join(pasta, 'livro.json'), 'utf-8')) as { chapters: Array<{ id: string; beatsPath?: string }> }
    livroJson.chapters.find((c) => c.id === 'P02')!.beatsPath = 'notas/minhas/batidas-p02.md'
    await writeFile(join(pasta, 'livro.json'), JSON.stringify(livroJson))

    expect(await lerBatidasDoLivro(LIVRO, 'P02', 'notas/minhas/batidas-p02.md')).toEqual({
      caminho: 'notas/minhas/batidas-p02.md',
      markdown: 'BATIDAS-DECLARADAS-P02',
    })
    const dossie = await montarDossie(LIVRO, 'P02')
    expect(dossie.texto).toContain('# Batidas do capítulo: notas/minhas/batidas-p02.md')
    expect(dossie.texto).not.toContain('BATIDAS-IMPLICITAS')
  })

  it('beatsPath declarado e ausente: nenhuma batida entra, mesmo com o implícito presente', async () => {
    const raiz = await pastaTemp('batidas-declaradas-ausentes')
    process.env.PLOT_LIVROS_DIR = join(raiz, 'livros')
    process.env.PLOT_DADOS_DIR = join(raiz, 'dados')
    const { pasta } = await criarLivro(process.env.PLOT_LIVROS_DIR)
    await mkdir(join(pasta, 'planejamento/batidas'), { recursive: true })
    await writeFile(join(pasta, 'planejamento/batidas', 'P02.md'), 'BATIDAS-IMPLICITAS\n')
    expect(await lerBatidasDoLivro(LIVRO, 'P02', 'notas/nao-existe.md')).toBeUndefined()
  })
})
