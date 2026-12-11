// Reauditoria confere (07/12/2026): na reauditoria, o required novo nasce só nas linhas que a revisão alterou
// (`regression`). Problema novo fora delas (`critical_existing`) vai para optional, salvo impasse estrutural.
import { describe, expect, it } from 'vitest'
import { instrucoesAuditor } from '../src/papeis/auditor'
import { rebaixarNovosForaDosTrechos } from '../src/livro/validacao'
import type { Achado, Parecer } from '../src/livro/parecer'

const continuidade = { summary: '', facts: [], openThreads: [] }

function achado(id: string, extra: Partial<Achado> = {}): Achado {
  return {
    id,
    severity: 'required',
    basis: 'critical_existing',
    evidence: { kind: 'candidate', quote: `trecho ${id}`, criterion: 'VOZ, Never' },
    issue: 'problema',
    instruction: 'conserte',
    ...extra,
  }
}

function parecer(findings: Achado[], verdict: Parecer['verdict'] = 'revise'): Parecer {
  return { chapterId: 'P10', verdict, findings, resolutions: [{ findingId: 'P10-09', status: 'resolved' }], continuity: continuidade }
}

describe('reauditoria confere', () => {
  it('required novo fora dos trechos alterados vira optional e o veredito passa a pass (caso P10-10, rodada-06)', () => {
    const { parecer: final, rebaixados } = rebaixarNovosForaDosTrechos(parecer([achado('P10-10')]), true)
    expect(rebaixados).toEqual(['P10-10'])
    expect(final.verdict).toBe('pass')
    expect(final.findings[0]!.severity).toBe('optional')
  })

  it('regression nas linhas alteradas continua required, inclusive a de VOZ', () => {
    const regressao = achado('P10-R7', {
      basis: 'regression',
      comparison: [{ quote: 'base' }],
      reason: 'a revisão pôs dois-pontos na narração, contra a VOZ',
    })
    const { parecer: final, rebaixados } = rebaixarNovosForaDosTrechos(parecer([regressao, achado('P10-11')]), true)
    expect(rebaixados).toEqual(['P10-11'])
    expect(final.verdict).toBe('revise')
    expect(final.findings.map((a) => [a.id, a.severity])).toEqual([
      ['P10-R7', 'required'],
      ['P10-11', 'optional'],
    ])
  })

  it('contradição factual (F-) preexistente segue required enquanto há rodada; voz e última rodada rebaixam', () => {
    const fatos = parecer([achado('F-03'), achado('V-02')])
    const comRodada = rebaixarNovosForaDosTrechos(fatos, true, true)
    expect(comRodada.rebaixados).toEqual(['V-02'])
    expect(comRodada.parecer.findings.map((a) => [a.id, a.severity])).toEqual([
      ['F-03', 'required'],
      ['V-02', 'optional'],
    ])
    expect(comRodada.parecer.verdict).toBe('revise')
    const ultima = rebaixarNovosForaDosTrechos(fatos, true, false)
    expect(ultima.rebaixados).toEqual(['F-03', 'V-02'])
    expect(ultima.parecer.verdict).toBe('pass')
  })

  it('unresolved continua required', () => {
    const { parecer: final } = rebaixarNovosForaDosTrechos(
      { ...parecer([achado('P10-09', { basis: 'unresolved' })]), resolutions: [{ findingId: 'P10-09', status: 'unresolved' }] },
      true,
    )
    expect(final.verdict).toBe('revise')
    expect(final.findings[0]!.severity).toBe('required')
  })

  it('impasse estrutural (authority_conflict) continua required e blocked', () => {
    const impasse = achado('P10-12', { evidence: { kind: 'authority_conflict', sources: ['CANON', 'plano'] } })
    const { parecer: final, rebaixados } = rebaixarNovosForaDosTrechos(parecer([impasse], 'blocked'), true)
    expect(rebaixados).toEqual([])
    expect(final.verdict).toBe('blocked')
  })

  it('a primeira auditoria não muda', () => {
    const inicial = parecer([achado('P10-R1', { basis: 'initial' })])
    expect(rebaixarNovosForaDosTrechos(inicial, false)).toEqual({ parecer: inicial, rebaixados: [] })
  })

  it('o auditor não manda mais apontar como required o erro achado fora dos trechos alterados', () => {
    expect(instrucoesAuditor).not.toContain('encontrado no restante do capítulo durante a reauditoria deve ser apontado como `required`')
    expect(instrucoesAuditor).toContain('Problema novo fora dos trechos alterados')
  })
})
