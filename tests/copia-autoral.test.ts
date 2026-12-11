import { mkdir, symlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { CopiaAutoralInvalidaError, lerCopiaAutoral } from '../src/livro/livro'
import { criarLivro, LIVRO, TEXTO_P02 } from './helpers/livro'
import { pastaTemp } from './helpers/tmp'

let livrosDir = ''

beforeEach(async () => {
  livrosDir = await pastaTemp('copia-autoral')
  process.env.PLOT_LIVROS_DIR = livrosDir
})

afterEach(() => {
  delete process.env.PLOT_LIVROS_DIR
})

describe('lerCopiaAutoral', () => {
  it('aceita cópia alterada fora das pastas e fontes protegidas', async () => {
    const { pasta } = await criarLivro(livrosDir)
    const editado = TEXTO_P02.replace('janela de carga', 'porta do galpão')
    await mkdir(join(pasta, 'revisao-autor'), { recursive: true })
    await writeFile(join(pasta, 'revisao-autor/P02.md'), editado)

    const lida = await lerCopiaAutoral(LIVRO, 'revisao-autor/P02.md', TEXTO_P02)
    expect(lida).toEqual({ texto: editado, caminhoRelativo: 'revisao-autor/P02.md' })
  })

  it('recusa caminho absoluto, fora do livro ou symlink apontando para fora', async () => {
    const { pasta } = await criarLivro(livrosDir)
    const fora = await pastaTemp('fora-do-livro')
    await writeFile(join(fora, 'externo.md'), 'Texto fora.\n')
    await symlink(join(fora, 'externo.md'), join(pasta, 'atalho.md'))

    await expect(lerCopiaAutoral(LIVRO, '/tmp/qualquer.md', TEXTO_P02)).rejects.toBeInstanceOf(CopiaAutoralInvalidaError)
    await expect(lerCopiaAutoral(LIVRO, '../fora.md', TEXTO_P02)).rejects.toBeInstanceOf(CopiaAutoralInvalidaError)
    await expect(lerCopiaAutoral(LIVRO, 'atalho.md', TEXTO_P02)).rejects.toBeInstanceOf(CopiaAutoralInvalidaError)
  })

  it('recusa cópia dentro de terrenos protegidos ou fontes declaradas no livro.json', async () => {
    const { pasta } = await criarLivro(livrosDir)
    await mkdir(join(pasta, 'rascunhos/P02'), { recursive: true })
    await writeFile(join(pasta, 'rascunhos/P02/copia.md'), 'Texto.\n')

    for (const proibido of ['manuscrito/P01.md', 'rascunhos/P02/copia.md', 'VOZ.md', 'CANON.md', 'planejamento/MAPA.md', 'livro.json']) {
      await expect(lerCopiaAutoral(LIVRO, proibido, TEXTO_P02)).rejects.toThrow(/cópia separada|não existe/i)
    }
  })

  it('recusa cópia vazia ou idêntica ao candidato', async () => {
    const { pasta } = await criarLivro(livrosDir)
    await writeFile(join(pasta, 'vazia.md'), '   \n\n')
    await writeFile(join(pasta, 'igual.md'), TEXTO_P02)

    await expect(lerCopiaAutoral(LIVRO, 'vazia.md', TEXTO_P02)).rejects.toThrow(/prosa não vazia/)
    await expect(lerCopiaAutoral(LIVRO, 'igual.md', TEXTO_P02)).rejects.toThrow(/use "aceitar"/)
  })

  it('recusa violação da base formal em linha alterada, mas tolera herança em linha não tocada', async () => {
    const { pasta } = await criarLivro(livrosDir)
    const baseComHeranca = [
      'Linha um com ponto e vírgula herdado; que não foi editada.',
      'Linha dois limpa para editar.',
    ].join('\n\n')

    const comErroNaEditada = [
      'Linha um com ponto e vírgula herdado; que não foi editada.',
      'Linha dois alterada com ponto e vírgula; proibido.',
    ].join('\n\n')
    await writeFile(join(pasta, 'ruim.md'), comErroNaEditada)
    await expect(lerCopiaAutoral(LIVRO, 'ruim.md', baseComHeranca)).rejects.toThrow(/base formal/)

    const editadaLimpa = [
      'Linha um com ponto e vírgula herdado; que não foi editada.',
      'Linha dois alterada sem violar nenhuma regra.',
    ].join('\n\n')
    await writeFile(join(pasta, 'boa.md'), editadaLimpa)
    const lida = await lerCopiaAutoral(LIVRO, 'boa.md', baseComHeranca)
    expect(lida.texto).toBe(editadaLimpa)
  })
})
