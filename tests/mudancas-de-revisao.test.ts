// Relatório final: o que as revisões de ato mudaram no texto aceito, reduzido às frases que mudaram. Sem modelo.
import { describe, expect, it } from 'vitest'
import { mudancasDeRevisao } from '../src/livro/fechamento'

describe('mudancasDeRevisao', () => {
  it('reduz o parágrafo trocado à frase que mudou', () => {
    const aceito = 'Primeiro.\n\nEle chegou cedo. O apito ficou do lado da lanterna. E saiu.\n\nÚltimo.'
    const final = 'Primeiro.\n\nEle chegou cedo. O apito ficou do lado do balde. E saiu.\n\nÚltimo.'
    expect(mudancasDeRevisao(aceito, final)).toEqual([{ antes: 'O apito ficou do lado da lanterna.', depois: 'O apito ficou do lado do balde.' }])
  })

  it('parágrafo cortado e parágrafo acrescentado', () => {
    expect(mudancasDeRevisao('A.\n\nB.\n\nC.', 'A.\n\nC.')).toEqual([{ antes: 'B.', depois: '' }])
    expect(mudancasDeRevisao('A.\n\nC.', 'A.\n\nB.\n\nC.')).toEqual([{ antes: '', depois: 'B.' }])
  })

  it('texto igual não tem mudança', () => {
    expect(mudancasDeRevisao('A.\n\nB.', 'A.\n\nB.\n')).toEqual([])
  })
})
