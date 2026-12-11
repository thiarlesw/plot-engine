// Casos da lógica de continuidade portada para o motor (fold ordenado, compromissos pelo ID, projeção, transições).
import { describe, expect, it } from 'vitest'
import { acumularContinuidade, projetarContinuidade, validarTransicoes, type CapituloAceito, type DeltaDeContinuidade } from '../src/livro/continuidade'

const compromisso = { id: 'A-c1-1', quem: 'Remi', oque: 'voltar', quando: 'D1 manhã', onde: 'casa', quote: 'Remi esconde a carta.', status: 'open' as const }
const delta = (parcial: Partial<DeltaDeContinuidade>): DeltaDeContinuidade => ({ summary: 'resumo', facts: [], openThreads: [], ...parcial })

const capitulos: CapituloAceito[] = [
  {
    chapterId: 'c1',
    order: 1,
    continuity: delta({
      summary: 'um',
      facts: [{ id: 'F-1', status: 'active', statement: 'A carta está escondida', quote: 'Remi esconde a carta.' }],
      openThreads: [{ id: 'T-1', status: 'open', description: 'Encontrar a carta', evidence: 'Fio aberto.' }],
      commitments: [compromisso],
    }),
  },
  {
    chapterId: 'c2',
    order: 2,
    continuity: delta({
      summary: 'dois',
      facts: [{ id: 'F-2', status: 'active', statement: 'Lorenzo sabe', quote: 'Lorenzo sabe.' }],
      openThreads: [{ id: 'T-1', status: 'advanced', description: 'Encontrar a carta', evidence: 'Fio avançado.' }],
      commitments: [{ ...compromisso, status: 'moved', quando: 'D2 manhã', quote: 'Lorenzo sabe.' }],
    }),
  },
  {
    chapterId: 'c3',
    order: 3,
    continuity: delta({
      openThreads: [{ id: 'T-1', status: 'closed', description: 'Encontrar a carta', evidence: 'Fio fechado.' }],
      commitments: [{ ...compromisso, status: 'kept', quando: 'D2 manhã', quote: 'Fio fechado.' }],
    }),
  },
]

describe('continuidade acumulada', () => {
  it('faz o fold em ordem de capítulo, sem mutar a entrada', () => {
    const desordenado = [capitulos[2]!, capitulos[0]!, capitulos[1]!]
    const acumulada = acumularContinuidade(desordenado)
    expect(acumulada.facts.map((f) => f.id)).toEqual(['F-1', 'F-2'])
    expect(acumulada.openThreads).toEqual([])
    expect(acumulada.closedThreads.map((t) => t.id)).toEqual(['T-1'])
    expect(acumulada.throughChapterOrder).toBe(3)
    expect(desordenado.map((c) => c.chapterId)).toEqual(['c3', 'c1', 'c2'])
  })

  it('substitui compromissos pelo ID e respeita a fronteira', () => {
    expect(acumularContinuidade(capitulos.slice(0, 1)).commitments).toEqual([{ ...compromisso, chapterId: 'c1' }])
    expect(acumularContinuidade(capitulos, { antesDaOrdem: 3 }).commitments).toEqual([
      { ...compromisso, status: 'moved', quando: 'D2 manhã', quote: 'Lorenzo sabe.', chapterId: 'c2' },
    ])
    expect(acumularContinuidade(capitulos).commitments[0]).toMatchObject({ status: 'kept', chapterId: 'c3' })
  })

  it('fato superado sai dos ativos', () => {
    const superado: CapituloAceito = { chapterId: 'c2', order: 2, continuity: delta({ facts: [{ id: 'F-1', status: 'superseded', statement: 'x', quote: 'q' }] }) }
    expect(acumularContinuidade([capitulos[0]!, superado]).facts).toEqual([])
  })

  it('a projeção do dossiê traz fatos ativos, fios abertos ou avançados, compromissos pendentes e os resumos', () => {
    const projecao = projetarContinuidade(capitulos, 3)
    expect(projecao.throughChapterOrder).toBe(2)
    expect(projecao.summaries).toEqual([{ chapterId: 'c1', summary: 'um' }, { chapterId: 'c2', summary: 'dois' }])
    expect(projecao.facts.map((f) => f.id)).toEqual(['F-1', 'F-2'])
    expect(projecao.openThreads).toEqual([{ id: 'T-1', status: 'advanced', description: 'Encontrar a carta', openedIn: 'c1', updatedIn: 'c2' }])
    expect(projecao.commitments).toHaveLength(1)
    expect(projecao.commitments[0]).toMatchObject({ status: 'moved' })
    // Capítulo kept sai da lista de pendentes.
    expect(projetarContinuidade(capitulos, 4).commitments).toEqual([])
  })

  it('recusa transições de fato e fio desconhecidos, fio reaberto e fio fechado que avança', () => {
    const vazio = { facts: [], openThreads: [], closedThreads: [] }
    expect(validarTransicoes(delta({ facts: [{ id: 'X', status: 'superseded', statement: 's', quote: 'q' }] }), vazio)).toMatch(/desconhecido/)
    expect(validarTransicoes(delta({ openThreads: [{ id: 'X', status: 'closed', description: 'd', evidence: 'e' }] }), vazio)).toMatch(/desconhecido/)
    const acumulada = acumularContinuidade(capitulos.slice(0, 1))
    expect(validarTransicoes(delta({ openThreads: [{ id: 'T-1', status: 'open', description: 'd', evidence: 'e' }] }), acumulada)).toMatch(/open/)
    const fechada = acumularContinuidade(capitulos)
    expect(validarTransicoes(delta({ openThreads: [{ id: 'T-1', status: 'advanced', description: 'd', evidence: 'e' }] }), fechada)).toMatch(/fechado/)
    expect(validarTransicoes(delta({ openThreads: [{ id: 'T-1', status: 'advanced', description: 'd', evidence: 'e' }] }), acumulada)).toBeUndefined()
    expect(() => acumularContinuidade([capitulos[0]!, { chapterId: 'c2', order: 2, continuity: delta({ openThreads: [{ id: 'T-9', status: 'closed', description: 'd', evidence: 'e' }] }) }])).toThrow(/capítulo c2/)
  })
})

describe('quem sabe o quê (revelações, porte do Bun)', () => {
  const base: CapituloAceito = {
    chapterId: 'P01',
    order: 1,
    continuity: delta({ facts: [{ id: 'F-missao', status: 'active', statement: 'O grupo protege o professor', quote: 'protege.' }] }),
  }

  it('revelação de fato ativo acumula quem sabe e desde quando, e entra na projeção do dossiê', () => {
    const p2: CapituloAceito = {
      chapterId: 'P02',
      order: 2,
      continuity: delta({ revelacoes: [{ factId: 'F-missao', quem: ['Marta'], quote: 'Marta ouviu.' }] }),
    }
    const p3: CapituloAceito = {
      chapterId: 'P03',
      order: 3,
      continuity: delta({
        facts: [{ id: 'F-hospital', status: 'active', statement: 'Lior esteve no hospital', quote: 'esteve.' }],
        revelacoes: [{ factId: 'F-hospital', quem: ['Leal'], quote: 'Leal viu.' }],
      }),
    }
    const acumulada = acumularContinuidade([base, p2, p3])
    expect(acumulada.facts.find((f) => f.id === 'F-missao')?.sabem).toEqual([{ quem: ['Marta'], desde: 'P02', quote: 'Marta ouviu.' }])
    expect(acumulada.facts.find((f) => f.id === 'F-hospital')?.sabem).toEqual([{ quem: ['Leal'], desde: 'P03', quote: 'Leal viu.' }])
    const projecao = projetarContinuidade([base, p2, p3], 4)
    expect(projecao.facts.find((f) => f.id === 'F-missao')).toMatchObject({ sabem: [{ quem: ['Marta'], desde: 'P02' }] })
  })

  it('recusa revelação de fato inexistente ou substituído no mesmo capítulo', () => {
    const acumulada = acumularContinuidade([base])
    const parcial = { facts: acumulada.facts, openThreads: [], closedThreads: [] }
    expect(validarTransicoes(delta({ revelacoes: [{ factId: 'F-nao-existe', quem: ['Remi'], quote: 'x' }] }), parcial)).toMatch(/F-nao-existe/)
    expect(
      validarTransicoes(
        delta({
          facts: [{ id: 'F-missao', status: 'superseded', statement: 'acabou', quote: 'acabou.' }],
          revelacoes: [{ factId: 'F-missao', quem: ['Remi'], quote: 'x' }],
        }),
        parcial,
      ),
    ).toMatch(/F-missao/)
    expect(validarTransicoes(delta({ revelacoes: [{ factId: 'F-missao', quem: ['Remi'], quote: 'x' }] }), parcial)).toBeUndefined()
  })
})

describe('kind e motivo dos fatos (porte do Bun, agents/autonovel-auditor.md:283-298)', () => {
  it('o fato ativo guarda kind e motivo; fato sem eles continua válido', async () => {
    const { continuidadeSchema } = await import('../src/livro/parecer')
    const comTipo = delta({
      facts: [
        { id: 'F-9', status: 'active', statement: 'Remi gira a aliança', quote: 'gira a aliança', kind: 'gesto', motivo: 'aliança girada' },
        { id: 'F-10', status: 'active', statement: 'Chove', quote: 'chove' },
      ],
    })
    expect(continuidadeSchema.parse(comTipo)).toEqual(comTipo)
    expect(() => continuidadeSchema.parse({ ...comTipo, facts: [{ ...comTipo.facts[0], kind: 'outro' }] })).toThrow()
    const acc = acumularContinuidade([{ chapterId: 'c9', order: 9, continuity: comTipo }])
    expect(acc.facts[0]).toMatchObject({ kind: 'gesto', motivo: 'aliança girada' })
    expect(acc.facts[1]).not.toHaveProperty('kind')
  })
})
