// Fatos de outros capítulos para a correção de ato: a consulta pelo trecho a corrigir acha o parágrafo que já fixou o
// objeto, mesmo sem nome de personagem nele (narrador em primeira pessoa). Sem modelo.
import { createClient } from '@libsql/client'
import { describe, expect, it } from 'vitest'
import { frasesDoTrecho } from '../src/inngest/aplicar-revisao-ato'
import { secaoDeFatosDosTrechos, TITULO_FATOS_DOS_TRECHOS } from '../src/memoria/ecos'

const cap = (capitulo: string, ordem: number, texto: string) => ({ capitulo, ordem, texto })
const enchimento = (n: number) =>
  Array.from({ length: n }, (_, i) => `O vento soprou forte na noite ${i} e todo mundo ficou dentro da barraca esperando.`).join('\n\n')

describe('frasesDoTrecho', () => {
  it('devolve a frase inteira onde o trecho está', () => {
    const texto = 'Nada mais. Na cozinha, o apito dele ficou do lado da lanterna da Irene, e ele riu. Depois saiu.'
    expect(frasesDoTrecho(texto, 'do lado da lanterna da Irene')).toBe('Na cozinha, o apito dele ficou do lado da lanterna da Irene, e ele riu.')
  })
  it('trecho que não está no texto vale por si', () => {
    expect(frasesDoTrecho('Outro texto.', 'trecho ausente')).toBe('trecho ausente')
  })
})

describe('secaoDeFatosDosTrechos', () => {
  it('acha o parágrafo que fixou o objeto, sem nome de personagem, inclusive em capítulo posterior', async () => {
    const banco = createClient({ url: ':memory:' })
    const p01 = `${enchimento(40)}\n\nEu aceitei, e guardei o apito de latão do lado da lanterna quebrada, e o Corvo me piscou o olho.`
    const p03 = `${enchimento(10)}\n\nO apito de latão continuava do lado da lanterna quebrada quando acordei.`
    const secao = await secaoDeFatosDosTrechos(banco, {
      livro: 'L',
      outros: [cap('P01', 1, p01), cap('P03', 3, p03)],
      trechos: [{ titulo: 'Trecho', texto: 'Na cozinha, o apito de latão ficou do lado da lanterna quebrada, e ele piscou o olho.' }],
      idioma: 'pt-BR',
    })
    expect(secao).toContain(TITULO_FATOS_DOS_TRECHOS)
    expect(secao).toContain('Capítulo P01, parágrafo 41: Eu aceitei, e guardei o apito')
    expect(secao).toContain('Capítulo P03')
    expect(secao).not.toContain('O vento soprou')
  })

  it('sem palavras raras em comum, não há seção', async () => {
    const banco = createClient({ url: ':memory:' })
    const secao = await secaoDeFatosDosTrechos(banco, {
      livro: 'L',
      outros: [cap('P01', 1, enchimento(30))],
      trechos: [{ titulo: 'Trecho', texto: 'Uma frase sobre o farol azul.' }],
      idioma: 'pt-BR',
    })
    expect(secao).toBeUndefined()
  })
})
