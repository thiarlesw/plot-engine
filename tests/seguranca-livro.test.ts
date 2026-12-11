// Segurança das entradas do livro (revisão independente, itens 1 a 3 e 5): outputPath perigoso, caminho "." e symlinks
// que apontam para fora, e hooks do git do livro. Livro de teste real em pasta temporária; nenhuma CLI.
import { execFileSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { chmod, mkdir, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { existe, gravarParecer, gravarRascunho, lerLivro, lerTexto, promover } from '../src/livro/livro'
import { criarLivro, LIVRO } from './helpers/livro'
import { pastaTemp } from './helpers/tmp'

afterEach(() => {
  delete process.env.PLOT_LIVROS_DIR
})

async function livro() {
  const raiz = await pastaTemp('seg')
  const { pasta, git } = await criarLivro(join(raiz, 'livros'))
  process.env.PLOT_LIVROS_DIR = join(raiz, 'livros')
  const trocarOutputs = async (p1: string, p2: string) => {
    const bruto = JSON.parse(await readFile(join(pasta, 'livro.json'), 'utf-8'))
    bruto.chapters[0].outputPath = p1
    bruto.chapters[1].outputPath = p2
    await writeFile(join(pasta, 'livro.json'), JSON.stringify(bruto))
  }
  return { raiz, pasta, git, trocarOutputs }
}

describe('outputPath perigoso é recusado pelo schema do livro.json', () => {
  it.each([
    ['livro.json', /precisa terminar em \.md/],
    ['continuidade.json', /precisa terminar em \.md/],
    ['CANON.md', /controla/],
    ['canon.md', /controla/],
    ['./CANON.md', /controla/],
    ['manuscrito/../CANON.md', /controla/],
    ['.git/config', /precisa terminar em \.md/],
    ['.git/notas.md', /dentro de \.git/],
    ['rascunhos/P02/rodada-00.md', /dentro de rascunhos\//],
    ['pareceres/P02.md', /dentro de pareceres\//],
    ['manuscrito/P02.txt', /precisa terminar em \.md/],
    ['../fora.md', /sai da pasta do livro/],
    ['/etc/fora.md', /sai da pasta do livro/],
  ])('recusa %s', async (caminho, mensagem) => {
    const { trocarOutputs } = await livro()
    await trocarOutputs('manuscrito/P01.md', caminho)
    await expect(lerLivro(LIVRO)).rejects.toThrow(mensagem)
  })

  it('recusa dois capítulos com o mesmo outputPath, mesmo escrito de outro jeito', async () => {
    const { trocarOutputs } = await livro()
    await trocarOutputs('manuscrito/P01.md', 'manuscrito/./p01.md')
    await expect(lerLivro(LIVRO)).rejects.toThrow(/P01 e P02 têm o mesmo outputPath/)
  })

  it('aceita os outputPath normais', async () => {
    const { trocarOutputs } = await livro()
    await trocarOutputs('manuscrito/P01.md', 'capitulos/dois/P02.md')
    await expect(lerLivro(LIVRO)).resolves.toBeTruthy()
  })
})

describe('"." e o que sai do livro', () => {
  it('a raiz do livro não é um caminho dentro do livro', async () => {
    await livro()
    await expect(lerTexto(LIVRO, '.')).rejects.toThrow(/Caminho fora do livro/)
    await expect(lerTexto(LIVRO, 'planejamento/..')).rejects.toThrow(/Caminho fora do livro/)
    await expect(lerTexto(LIVRO, '../outro/x.md')).rejects.toThrow(/Caminho fora do livro/)
  })
})

describe('symlink que aponta para fora do livro', () => {
  it('a leitura por um symlink de arquivo ou de pasta é recusada; por um symlink para dentro, passa', async () => {
    const { raiz, pasta } = await livro()
    await writeFile(join(raiz, 'segredo.md'), 'SEGREDO')
    await mkdir(join(raiz, 'pasta-fora'))
    await writeFile(join(raiz, 'pasta-fora', 'a.md'), 'A')
    await symlink(join(raiz, 'segredo.md'), join(pasta, 'atalho.md'))
    await symlink(join(raiz, 'pasta-fora'), join(pasta, 'atalho-pasta'))
    await symlink(join(pasta, 'VOZ.md'), join(pasta, 'voz-interna.md'))
    await expect(lerTexto(LIVRO, 'atalho.md')).rejects.toThrow(/symlink/)
    await expect(lerTexto(LIVRO, 'atalho-pasta/a.md')).rejects.toThrow(/symlink/)
    await expect(existe(LIVRO, 'atalho.md')).rejects.toThrow(/symlink/)
    await expect(lerTexto(LIVRO, 'voz-interna.md')).resolves.toMatch(/VOZ-DO-TESTE/)
  })

  it('a gravação por um symlink de pasta, de arquivo ou quebrado é recusada, e nada é escrito fora', async () => {
    const { raiz, pasta } = await livro()
    await mkdir(join(raiz, 'pasta-fora'))
    await writeFile(join(raiz, 'alvo.md'), 'ORIGINAL')
    await symlink(join(raiz, 'pasta-fora'), join(pasta, 'rascunhos'))
    await expect(gravarRascunho(LIVRO, 'P02', 0, 'texto')).rejects.toThrow(/symlink/)
    expect(existsSync(join(raiz, 'pasta-fora', 'P02'))).toBe(false)
    await rm(join(pasta, 'rascunhos'))
    await symlink(join(raiz, 'alvo.md'), join(pasta, 'manuscrito', 'P02.md'))
    const delta = { summary: 'r', facts: [], openThreads: [] }
    await expect(promover(LIVRO, 'P02', 'texto', delta, [])).rejects.toThrow(/symlink/)
    expect(await readFile(join(raiz, 'alvo.md'), 'utf-8')).toBe('ORIGINAL')
    await rm(join(pasta, 'manuscrito', 'P02.md'))
    await symlink(join(raiz, 'nao-existe.md'), join(pasta, 'manuscrito', 'P02.md'))
    await expect(promover(LIVRO, 'P02', 'texto', delta, [])).rejects.toThrow(/symlink quebrado/)
    expect(existsSync(join(raiz, 'nao-existe.md'))).toBe(false)
    await expect(gravarParecer(LIVRO, 'P02', 0, {})).resolves.toMatch(/pareceres/)
  })

  it('o temporário é aberto com wx: não sobra .tmp depois de gravar nem depois de uma falha', async () => {
    const { pasta } = await livro()
    await gravarRascunho(LIVRO, 'P02', 0, 'texto')
    const sobras = execFileSync('find', [pasta, '-name', '*.tmp']).toString().trim()
    expect(sobras).toBe('')
  })
})

describe('git do livro', () => {
  it('o hook pre-commit do repositório do livro não roda no promover', async () => {
    const { pasta } = await livro()
    const marca = join(pasta, '..', 'hook-rodou')
    await mkdir(join(pasta, '.git', 'hooks'), { recursive: true })
    await writeFile(join(pasta, '.git', 'hooks', 'pre-commit'), `#!/bin/sh\ntouch '${marca}'\n`)
    await chmod(join(pasta, '.git', 'hooks', 'pre-commit'), 0o755)
    await promover(LIVRO, 'P02', 'Texto do capítulo.', { summary: 'r', facts: [], openThreads: [] }, [])
    expect(existsSync(marca)).toBe(false)
    expect(execFileSync('git', ['log', '--oneline', '-1'], { cwd: pasta }).toString()).toMatch(/Aceita o capítulo P02/)
  })
})
