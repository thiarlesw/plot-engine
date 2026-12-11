// Triagem do revisor (08/12/2026, M8): toda escrita/edição de prosa roda em Opus; revisor-leve usa Opus medium.
// Os achados abaixo são textos de ensaio inventados para este teste, no formato dos pareceres reais.
import { describe, expect, it } from 'vitest'
import { PAPEIS } from '../src/livro/chamada'
import { ehCorrecaoPequena, papelDoRevisor } from '../src/livro/correcao-pequena'
import type { Achado } from '../src/livro/parecer'
import { instrucoesRevisor } from '../src/papeis/revisor'

function achado(id: string, issue: string, instruction: string, extra: Partial<Achado> = {}): Achado {
  return { id, severity: 'required', basis: 'initial', evidence: { kind: 'candidate', quote: `trecho ${id}` }, issue, instruction, ...extra }
}

// Dois-pontos e palavra repetida.
const doisPontos = achado(
  'P10-R7',
  'Dois-pontos na narração de Remi, na frase do boletim da véspera, criado pela revisão. É infração da base formal.',
  "Troque os dois-pontos por vírgula ou divida a frase em duas. Na mesma passagem, tire um dos dois 'embaixo'.",
)
// Pronome sem antecedente claro e fala sem marca.
const pronome = achado(
  'P10-10',
  'O parágrafo abre com Mendes como sujeito, mas o último nome citado antes do pronome é Bia. O leitor não sabe quem fez o gesto nem quem fala.',
  'Troque o pronome desse gesto pelo nome de quem o faz. Na fala seguinte, ponha uma marca de quem fala. Não mexa no conteúdo do gesto nem no da fala.',
)
// Troca explícita curta, sem tipo nomeado.
const trocaCurta = achado('X-1', 'O nome do navio está errado.', 'Troque "Almirante" por "Aurora".')
// Figura (anáfora e tríade): pede julgamento de prosa.
const figura = achado(
  'P10-09',
  "Na voz de Remi, o capítulo usa duas figuras dessa família: uma anáfora ('Tem rede. Tem anzol.') e uma tríade com remate.",
  "Deixe no capítulo só uma das duas figuras. Se ela ficar, desfaça a repetição de 'Tem' na fala seguinte.",
)
// Rubrica que a VOZ proíbe.
const voz = achado(
  'P09-R12',
  'Nesta rubrica, "diz ele" vem seguido da locução de modo "mais baixo". O guia de Lior proíbe isso de forma expressa.',
  'Tire "mais baixo" da oração do verbo de fala.',
)

describe('triagem do revisor', () => {
  it('pontuação, base formal, pronome, marca de quem fala e troca explícita curta são correção pequena', () => {
    expect(ehCorrecaoPequena(doisPontos)).toBe(true)
    expect(ehCorrecaoPequena(pronome)).toBe(true)
    expect(ehCorrecaoPequena(trocaCurta)).toBe(true)
  })

  it('voz, figura, frase nova, unresolved, achado sem citação e instrução longa ficam no Opus', () => {
    expect(ehCorrecaoPequena(figura)).toBe(false)
    expect(ehCorrecaoPequena(voz)).toBe(false)
    expect(ehCorrecaoPequena(achado('A', 'Vírgula solta.', 'Escreva uma frase nova que ligue os dois parágrafos.'))).toBe(false)
    expect(ehCorrecaoPequena({ ...doisPontos, basis: 'unresolved' })).toBe(false)
    expect(ehCorrecaoPequena({ ...doisPontos, category: 'voice' })).toBe(false)
    expect(ehCorrecaoPequena({ ...doisPontos, category: 'recitacao' })).toBe(false)
    expect(ehCorrecaoPequena({ ...doisPontos, category: 'deriva_registro' })).toBe(false)
    expect(ehCorrecaoPequena({ ...doisPontos, category: 'tique_ficha' })).toBe(false)
    expect(
      ehCorrecaoPequena({ ...doisPontos, evidence: { kind: 'plan_omission', requirement: { sourceId: 'plano', quote: 'x' }, coverage: 'full_candidate' } }),
    ).toBe(false)
    expect(ehCorrecaoPequena({ ...doisPontos, instruction: `Troque a vírgula. ${'x'.repeat(400)}` })).toBe(false)
  })

  it('o ciclo de correção pequena usa revisor-leve em Opus medium (antes Sonnet; M8)', () => {
    expect(papelDoRevisor([doisPontos, pronome], undefined, 1)).toBe('revisor-leve')
    expect(papelDoRevisor([doisPontos, figura], undefined, 1)).toBe('revisor')
    expect(papelDoRevisor([doisPontos], 'Resolver só o X-2', 1)).toBe('revisor')
    expect(papelDoRevisor([], 'nota', 1)).toBe('revisor')
  })

  it('regressão, unresolved e tentativa 2 escolhem revisor-forte (claude/opus-high)', () => {
    expect(papelDoRevisor([{ ...doisPontos, basis: 'regression' }], undefined, 1)).toBe('revisor-forte')
    expect(papelDoRevisor([{ ...doisPontos, basis: 'unresolved' }], undefined, 1)).toBe('revisor-forte')
    expect(papelDoRevisor([doisPontos], undefined, 2)).toBe('revisor-forte')
  })

  it('o revisor leve é Opus medium, o revisor é Opus medium e o revisor forte é Opus high', () => {
    expect(PAPEIS['revisor-leve'].modelo).toMatchObject({ provider: 'plot/claude', modelId: 'claude/opus-medium' })
    expect(PAPEIS['revisor-leve'].instrucoes).toBe(instrucoesRevisor)
    expect(PAPEIS.revisor.modelo).toMatchObject({ modelId: 'claude/opus-medium' })
    expect(PAPEIS['revisor-forte'].modelo).toMatchObject({ provider: 'plot/claude', modelId: 'claude/opus-high' })
    expect(PAPEIS['revisor-forte'].instrucoes).toBe(instrucoesRevisor)
  })
})
