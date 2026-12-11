import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { conferirPlano } from '../src/livro/conferencia'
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

async function preparar(nome: string) {
  const raiz = await pastaTemp(nome)
  process.env.PLOT_LIVROS_DIR = join(raiz, 'livros')
  process.env.PLOT_DADOS_DIR = join(raiz, 'dados')
  const { pasta } = await criarLivro(process.env.PLOT_LIVROS_DIR)
  const escrever = async (relativo: string, texto: string) => writeFile(join(pasta, relativo), texto)
  return { pasta, escrever }
}

const DOIS_EXEMPLOS = [
  '> Remi abriu a porta do galpão devagar e contou as caixas empilhadas antes de dizer qualquer palavra.',
  '',
  '> O guindaste parou no meio do turno e o silêncio desceu sobre a doca inteira de uma vez.',
].join('\n')

describe('conferirPlano: avisos de preparo da voz e do plano', () => {
  it('[TODO na VOZ, voz sem exemplo e plano raso viram três avisos, sem bloquear', async () => {
    const { escrever } = await preparar('preparo-tudo')
    await escrever('VOZ.md', '# Voz\n\n[TODO: decidir como Remi conta]\n\nRegras de voz em lista, sem exemplo nenhum.\n')
    const { bloqueios, avisos } = await conferirPlano(LIVRO, 'P02')
    expect(bloqueios).toEqual([])
    expect(avisos.some((a) => a.includes('Ficou "TODO" em VOZ.md'))).toBe(true)
    expect(avisos.some((a) => a.includes('não traz trechos de exemplo da prosa do narrador'))).toBe(true)
    expect(avisos.some((a) => a.includes('pouca matéria para as 40 palavras pedidas'))).toBe(true)
  })

  it('dois trechos citados na voz calam o aviso de exemplo; [TODO no CANON avisa', async () => {
    const { escrever } = await preparar('preparo-exemplos')
    await escrever('VOZ.md', `# Voz\n\n${DOIS_EXEMPLOS}\n`)
    await escrever('CANON.md', '# Canon\n\n[TODO: nome do navio]\n')
    const { avisos } = await conferirPlano(LIVRO, 'P02')
    expect(avisos.some((a) => a.includes('não traz trechos de exemplo'))).toBe(false)
    expect(avisos.some((a) => a.includes('Ficou "TODO" em CANON.md'))).toBe(true)
  })

  it('um bloco só de citação não conta como exemplo', async () => {
    const { escrever } = await preparar('preparo-um-bloco')
    await escrever('VOZ.md', '# Voz\n\n> Remi abriu a porta do galpão devagar e contou as caixas empilhadas antes de dizer qualquer palavra.\n')
    const { avisos } = await conferirPlano(LIVRO, 'P02')
    expect(avisos.some((a) => a.includes('não traz trechos de exemplo'))).toBe(true)
  })

  it('plano do capítulo com matéria para o mínimo não avisa raso', async () => {
    const { pasta, escrever } = await preparar('preparo-plano-denso')
    await escrever('VOZ.md', `# Voz\n\n${DOIS_EXEMPLOS}\n`)
    const mapa = join(pasta, 'planejamento/MAPA.md')
    const denso = `${'Remi cruza o cais com a carta de embarque na mão, confere a doca nove, fala com o capitão do turno e volta ao galpão. '.repeat(3)}Cenas S2A e S2B.`
    await writeFile(mapa, (await readFile(mapa, 'utf-8')).replace('PLANO-DE-P02: Remi parte. Cenas S2A e S2B.', denso))
    const { avisos } = await conferirPlano(LIVRO, 'P02')
    expect(avisos.some((a) => a.includes('pouca matéria'))).toBe(false)
  })
})
