import { describe, expect, it } from 'vitest'
import { findCitation } from '../src/livro/citacao'

const texto = 'Primeira linha com “aspas” e travessão — aqui.\nSegunda linha única.\nSegunda linha única repetida? Não: repetida.\nFim.'

describe('findCitation', () => {
  it('acha uma citação única e devolve a posição e o trecho como está no texto', () => {
    const r = findCitation(texto, 'Primeira linha')
    expect(r).toMatchObject({ ok: true, matchStart: 0, matchEnd: 14, matchedQuote: 'Primeira linha' })
  })

  it('recusa citação ausente, vazia e ambígua', () => {
    expect(findCitation(texto, 'frase que não existe')).toMatchObject({ ok: false, error: expect.stringContaining('não localizada') })
    expect(findCitation(texto, '')).toMatchObject({ ok: false })
    expect(findCitation(texto, 'Segunda linha única')).toMatchObject({ ok: false, ambiguous: true })
  })

  it('tolera aspas curvas, travessão e espaços repetidos, e devolve o trecho original', () => {
    const r = findCitation(texto, 'com "aspas" e travessão - aqui')
    expect(r).toMatchObject({ ok: true, matchedQuote: 'com “aspas” e travessão — aqui' })
    const duplo = 'um  dois   três'
    expect(findCitation(duplo, 'dois três')).toMatchObject({ ok: true, matchedQuote: 'dois   três' })
  })

  it('conta as linhas só quando pedido', () => {
    expect(findCitation(texto, 'Fim.', { lineNumbers: true })).toMatchObject({ ok: true, startLine: 4, endLine: 4 })
    expect(findCitation(texto, 'Fim.')).not.toHaveProperty('startLine')
  })
})
