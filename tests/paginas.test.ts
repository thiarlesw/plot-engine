import { describe, expect, it } from 'vitest'
import { acumularContinuidade, type CapituloAceito, type DeltaDeContinuidade } from '../src/livro/continuidade'
import { paginasDaMemoria, secaoPaginas } from '../src/livro/paginas'

const delta = (parcial: Partial<DeltaDeContinuidade>): DeltaDeContinuidade => ({ summary: 'resumo', facts: [], openThreads: [], ...parcial })

const capitulos: CapituloAceito[] = [
  {
    chapterId: 'P01',
    order: 1,
    continuity: delta({
      facts: [
        { id: 'F-1', status: 'active', statement: 'Remi gira a aliança', quote: 'girou a aliança', kind: 'gesto', motivo: 'aliança girada' },
        { id: 'F-2', status: 'active', statement: 'Terça de manhã', quote: 'terça cedo', kind: 'tempo' },
        { id: 'F-3', status: 'active', statement: 'Remi esconde a carta', quote: 'escondeu a carta', kind: 'saber' },
        { id: 'F-4', status: 'active', statement: 'Lorenzo promete voltar', quote: 'eu volto', kind: 'promessa' },
      ],
      openThreads: [{ id: 'T-0001-001', status: 'open', description: 'A carta', evidence: 'a carta sumiu' }],
      commitments: [{ id: 'A-P01-1', quem: 'Lorenzo', oque: 'voltar', quando: 'D2 cedo', onde: 'cais', quote: 'eu volto', status: 'open' }],
    }),
  },
  {
    chapterId: 'P02',
    order: 2,
    continuity: delta({
      facts: [{ id: 'F-5', status: 'active', statement: 'De novo a aliança', quote: 'a aliança outra vez', kind: 'gesto', motivo: 'Aliança girada' }],
      revelacoes: [{ factId: 'F-3', quem: ['Lorenzo'], quote: 'Lorenzo viu a carta' }],
    }),
  },
]

describe('páginas da memória (porte de paginas-livro.js do Bun)', () => {
  const acc = acumularContinuidade(capitulos)

  it('monta as cinco páginas na ordem da escrita do Bun', () => {
    const paginas = paginasDaMemoria(acc)
    expect(paginas.map((p) => p.id)).toEqual(['repertorio-recorrente', 'linha-do-tempo', 'quem-sabe-o-que', 'fios-e-promessas', 'acordos-e-licoes'])
    const por = Object.fromEntries(paginas.map((p) => [p.id, p.conteudo]))
    expect(por['repertorio-recorrente']).toContain('- aliança girada — P01, P02 (2 vezes)')
    expect(por['linha-do-tempo']).toContain('- P01 · Terça de manhã — «terça cedo»')
    expect(por['linha-do-tempo']).toContain('- P01 · D2 cedo: Lorenzo — voltar (open)')
    expect(por['quem-sabe-o-que']).toContain('  - sabem desde P02: Lorenzo — «Lorenzo viu a carta»')
    expect(por['fios-e-promessas']).toContain('- T-0001-001 (aberto em P01): A carta — «a carta sumiu»')
    expect(por['acordos-e-licoes']).toContain('- F-4 (P01): Lorenzo promete voltar — «eu volto»')
  })

  it('continuidade sem nada demonstrável não gera seção', () => {
    expect(secaoPaginas(acumularContinuidade([]))).toBe('')
    expect(secaoPaginas(acc)).toMatch(/^# Memória da história preparada para este capítulo\n/)
    expect(secaoPaginas(acc)).toContain('## Conhecimento permitido ao POV')
  })
})
