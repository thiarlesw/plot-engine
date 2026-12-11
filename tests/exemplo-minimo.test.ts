// O exemplo em exemplos/livro-minimo/ precisa passar na conferência do livro
// inteiro, sem nenhuma chamada de modelo: copia a pasta para um tmp,
// inicializa o git nela (o motor exige que a pasta do livro seja a raiz do
// próprio repositório) e confere.
import { execFileSync } from 'node:child_process'
import { cp, mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'
import { conferirLivro } from '../src/livro/conferencia'
import { pastaTemp } from './helpers/tmp'

afterEach(() => {
  delete process.env.PLOT_LIVROS_DIR
  delete process.env.PLOT_DADOS_DIR
})

describe('exemplo mínimo', () => {
  it('passa no conferirLivro sem bloqueios', async () => {
    const raiz = await pastaTemp('exemplo-minimo')
    const livros = join(raiz, 'livros')
    await mkdir(livros, { recursive: true })
    const origem = fileURLToPath(new URL('../exemplos/livro-minimo/', import.meta.url))
    const pasta = join(livros, 'livro-minimo')
    await cp(origem, pasta, { recursive: true })
    const git = (...args: string[]) =>
      execFileSync('git', ['-c', 'user.name=teste', '-c', 'user.email=teste@localhost', ...args], { cwd: pasta, stdio: 'pipe' })
    git('init', '-q', '-b', 'main')
    git('add', '-A')
    git('commit', '-q', '-m', 'base')

    process.env.PLOT_LIVROS_DIR = livros
    const res = await conferirLivro('livro-minimo')
    expect(res.bloqueios).toEqual([])
    expect(res.capitulosProntos).toEqual([])
    expect(res.capitulosPendentes).toEqual(['P01', 'P02'])
  })
})
