// `conferirPlano`: pasta do livro precisa ser um repositório git próprio.
import { execFileSync } from 'node:child_process'
import { rm } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { conferirPlano } from '../src/livro/conferencia'
import { criarLivro, LIVRO } from './helpers/livro'
import { pastaTemp } from './helpers/tmp'

afterEach(() => {
  delete process.env.PLOT_LIVROS_DIR
  delete process.env.PLOT_DADOS_DIR
})

const MENSAGEM = `A pasta do livro "${LIVRO}" não é um repositório git: rode "git init" nela (e faça o primeiro commit) antes de escrever.`

describe('conferir-plano: pasta do livro é um repositório git', () => {
  it('livro com git: sem bloqueio', async () => {
    const raiz = await pastaTemp('git')
    await criarLivro(join(raiz, 'livros'))
    process.env.PLOT_LIVROS_DIR = join(raiz, 'livros')
    expect((await conferirPlano(LIVRO, 'P02')).bloqueios).toEqual([])
  })

  it('sem .git: bloqueia antes de qualquer chamada', async () => {
    const raiz = await pastaTemp('git')
    const livro = await criarLivro(join(raiz, 'livros'))
    await rm(join(livro.pasta, '.git'), { recursive: true })
    process.env.PLOT_LIVROS_DIR = join(raiz, 'livros')
    expect((await conferirPlano(LIVRO, 'P02')).bloqueios).toEqual([MENSAGEM])
  })

  it('pasta de livro dentro de outro repositório (sem .git próprio) também bloqueia', async () => {
    const raiz = await pastaTemp('git')
    const livro = await criarLivro(join(raiz, 'livros'))
    await rm(join(livro.pasta, '.git'), { recursive: true })
    execFileSync('git', ['init', '-q', join(raiz, 'livros')])
    process.env.PLOT_LIVROS_DIR = join(raiz, 'livros')
    expect((await conferirPlano(LIVRO, 'P02')).bloqueios).toEqual([MENSAGEM])
  })
})
