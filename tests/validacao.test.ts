import { describe, expect, it } from 'vitest'
import { acumularContinuidade } from '../src/livro/continuidade'
import type { Parecer } from '../src/livro/parecer'
import { buildChangedSpans, vincularFindingsAosTrechos } from '../src/livro/trechos'
import { validarParecer } from '../src/livro/validacao'

const candidato = 'Primeira linha do capítulo.\nSegunda linha, com o objeto na mesa.\nTerceira linha, a porta aberta.'
const dossie = 'PLANO: a porta fica aberta no fim.'
const vazio = acumularContinuidade([])

const parecer = (p: Partial<Parecer> = {}): Parecer => ({
  chapterId: 'P02',
  verdict: 'pass',
  findings: [],
  resolutions: [],
  sceneCoverage: [],
  continuity: { summary: 'r', facts: [], openThreads: [] },
  ...p,
})
const achado = (id: string, quote: string, extra: object = {}) => ({
  id, severity: 'required' as const, basis: 'initial' as const, evidence: { kind: 'candidate' as const, quote }, issue: 'i', instruction: 'x', ...extra,
})
const validar = (p: Parecer, extra: { base?: string; trechos?: ReturnType<typeof buildChangedSpans> } = {}) =>
  validarParecer({ parecer: p, capitulo: 'P02', candidato, dossie, acumulada: vazio, trechos: [], ...extra })

describe('validarParecer', () => {
  it('aceita um parecer com citações literais e únicas', () => {
    const p = parecer({
      verdict: 'revise',
      findings: [achado('F1', 'o objeto na mesa')],
      continuity: {
        summary: 'r',
        facts: [{ id: 'F-1', status: 'active', statement: 's', quote: 'a porta aberta' }],
        openThreads: [{ id: 'T-1', status: 'open', description: 'd', evidence: 'Primeira linha' }],
        commitments: [{ id: 'A-P02-1', quem: 'q', oque: 'o', quando: 'q', onde: 'o', quote: 'Segunda linha', status: 'open' }],
      },
    })
    expect(validar(p)).toEqual([])
  })

  it('revise exige ao menos um finding required; pass não pode ter required', () => {
    const opcional = achado('F1', 'o objeto na mesa', { severity: 'optional' })
    expect(validar(parecer({ verdict: 'revise', findings: [] })).join('\n')).toMatch(/revise.*required/)
    expect(validar(parecer({ verdict: 'revise', findings: [opcional] })).join('\n')).toMatch(/revise.*required/)
    expect(validar(parecer({ verdict: 'pass', findings: [achado('F1', 'o objeto na mesa')] })).join('\n')).toMatch(/pass.*required/)
    expect(validar(parecer({ verdict: 'pass', findings: [opcional] }))).toEqual([])
    expect(validar(parecer({ verdict: 'revise', findings: [achado('F1', 'o objeto na mesa')] }))).toEqual([])
  })

  it('recusa citação falsa em finding, fato, fio e compromisso, cada uma com o seu ID', () => {
    const p = parecer({
      verdict: 'revise',
      findings: [achado('F1', 'frase inventada')],
      continuity: {
        summary: 'r',
        facts: [{ id: 'F-1', status: 'active', statement: 's', quote: 'fato inventado' }],
        openThreads: [{ id: 'T-1', status: 'open', description: 'd', evidence: 'fio inventado' }],
        commitments: [{ id: 'A-P02-1', quem: 'q', oque: 'o', quando: 'q', onde: 'o', quote: 'compromisso inventado', status: 'open' }],
      },
    })
    const erros = validar(p)
    expect(erros).toHaveLength(4)
    expect(erros.join('\n')).toMatch(/Achado F1.*não está no capítulo/)
    expect(erros.join('\n')).toMatch(/fato F-1/)
    expect(erros.join('\n')).toMatch(/fio T-1/)
    expect(erros.join('\n')).toMatch(/compromisso A-P02-1/)
  })

  it('recusa citação ambígua e chapterId trocado', () => {
    const repetido = 'a porta. a porta.'
    const erros = validarParecer({ parecer: parecer({ chapterId: 'P09', findings: [achado('F1', 'a porta')] }), capitulo: 'P02', candidato: repetido, dossie, acumulada: vazio, trechos: [] })
    expect(erros.join('\n')).toMatch(/chapterId é "P09"/)
    expect(erros.join('\n')).toMatch(/ambígua/)
  })

  it('a omissão de plano cita o dossiê, não o capítulo; comparison cita o texto da auditoria anterior', () => {
    const omissao = achado('F1', 'x', { evidence: { kind: 'plan_omission', requirement: { sourceId: 'plano', quote: 'a porta fica aberta' }, coverage: 'full_candidate' } })
    expect(validar(parecer({ verdict: 'revise', findings: [omissao] }))).toEqual([])
    const falsa = achado('F1', 'x', { evidence: { kind: 'plan_omission', requirement: { sourceId: 'plano', quote: 'não está no plano' }, coverage: 'full_candidate' } })
    expect(validar(parecer({ verdict: 'revise', findings: [falsa] })).join('\n')).toMatch(/dossiê/)
    // O plano repete a exigência (plano do capítulo e mapa do livro): basta existir no dossiê.
    const repetida = achado('F1', 'x', { evidence: { kind: 'plan_omission', requirement: { sourceId: 'plano', quote: 'a porta' }, coverage: 'full_candidate' } })
    const dossieRepetido = 'PLANO: a porta fica aberta no fim.\nMAPA: a porta fica aberta.'
    expect(validarParecer({ parecer: parecer({ verdict: 'revise', findings: [repetida] }), capitulo: 'P02', candidato: 'x', dossie: dossieRepetido, acumulada: vazio, trechos: [] })).toEqual([])
    const regressao = achado('F2', 'o objeto na mesa', { basis: 'regression', reason: 'r', comparison: [{ quote: 'texto da base' }] })
    expect(validar(parecer({ verdict: 'revise', findings: [regressao] }), { base: 'o texto da base antes da revisão' })).toEqual([])
    expect(validar(parecer({ verdict: 'revise', findings: [regressao] }), { base: 'outra coisa' }).join('\n')).toMatch(/comparison/)
  })

  it('recusa transição de continuidade inválida contra o que já foi aceito', () => {
    const p = parecer({ continuity: { summary: 'r', facts: [], openThreads: [{ id: 'T-9', status: 'advanced', description: 'd', evidence: 'Primeira linha' }] } })
    expect(validar(p).join('\n')).toMatch(/Continuidade: Fio com ID desconhecido/)
  })

  describe('trechos alterados (changedSpanChecks)', () => {
    const base = 'linha um\nlinha dois com defeito\nlinha três'
    const novo = 'linha um\nlinha dois corrigida\nlinha três\nlinha quatro nova'
    const trechos = buildChangedSpans(base, novo)
    const comTrechos = (p: Parecer) => validarParecer({ parecer: p, capitulo: 'P02', candidato: novo, dossie, acumulada: vazio, base, trechos })

    it('exige uma resposta por trecho, sem repetir nem inventar ID', () => {
      expect(trechos.map((t) => t.spanId)).toEqual(['T001', 'T002'])
      expect(comTrechos(parecer()).join('\n')).toMatch(/sem resposta para: T001, T002/)
      expect(comTrechos(parecer({ changedSpanChecks: [{ spanId: 'T001', status: 'ok' }] })).join('\n')).toMatch(/sem resposta para: T002/)
      expect(comTrechos(parecer({ changedSpanChecks: [{ spanId: 'T001', status: 'ok' }, { spanId: 'T001', status: 'ok' }, { spanId: 'T002', status: 'ok' }] })).join('\n')).toMatch(/desconhecido ou repetido: T001/)
      expect(comTrechos(parecer({ changedSpanChecks: [{ spanId: 'T001', status: 'ok' }, { spanId: 'T009', status: 'ok' }, { spanId: 'T002', status: 'ok' }] })).join('\n')).toMatch(/T009/)
      expect(comTrechos(parecer({ changedSpanChecks: [{ spanId: 'T001', status: 'ok' }, { spanId: 'T002', status: 'ok' }] }))).toEqual([])
    })

    it('"ok" não vale quando uma citação do parecer toca o trecho; "finding" exige um finding ligado a ele', () => {
      // Reauditoria: o required novo não pode vir com basis initial (regra do Bun, politica.js:3384), e o que toca trecho
      // alterado é regression, não critical_existing (politica.js:3484; segunda auditoria, achado 5b).
      const tocando = achado('F1', 'linha dois corrigida', { basis: 'regression', reason: 'r', comparison: [{ quote: 'linha dois com defeito' }] })
      const ok = [{ spanId: 'T001', status: 'ok' as const }, { spanId: 'T002', status: 'ok' as const }]
      expect(comTrechos(parecer({ verdict: 'revise', findings: [tocando], changedSpanChecks: ok })).join('\n')).toMatch(/T001 com status "ok"/)
      const certo = [{ spanId: 'T001', status: 'finding' as const, findingId: 'F1' }, { spanId: 'T002', status: 'ok' as const }]
      expect(comTrechos(parecer({ verdict: 'revise', findings: [tocando], changedSpanChecks: certo }))).toEqual([])
      const errado = [{ spanId: 'T001', status: 'finding' as const, findingId: 'F9' }, { spanId: 'T002', status: 'ok' as const }]
      expect(comTrechos(parecer({ verdict: 'revise', findings: [tocando], changedSpanChecks: errado })).join('\n')).toMatch(/T001 com status "finding"/)
    })

    it('regra única: finding aceita ID do parecer anterior ligado ao trecho (resolvido ou não) ou do atual com citação nele; ok só sem nenhum', () => {
      // R1 é do parecer anterior, ligado ao T001 pelo texto-base; o parecer atual não cita nada.
      const ligados = vincularFindingsAosTrechos(trechos, [{ id: 'R1', evidence: { kind: 'candidate', quote: 'linha dois' } }], base, novo)
      expect(ligados[0]!.findings).toEqual(['R1'])
      const validarLigados = (p: Parecer) => validarParecer({ parecer: p, capitulo: 'P02', candidato: novo, dossie, acumulada: vazio, base, trechos: ligados, requiredAnteriores: p.resolutions.map((r) => r.findingId) })
      const doAnterior = [{ spanId: 'T001', status: 'finding' as const, findingId: 'R1' }, { spanId: 'T002', status: 'ok' as const }]
      expect(validarLigados(parecer({ resolutions: [{ findingId: 'R1', status: 'resolved' }], changedSpanChecks: doAnterior }))).toEqual([])
      const ok = [{ spanId: 'T001', status: 'ok' as const }, { spanId: 'T002', status: 'ok' as const }]
      expect(validarLigados(parecer({ changedSpanChecks: ok })).join('\n')).toMatch(/T001 com status "ok".*R1/)
      const outro = [{ spanId: 'T001', status: 'finding' as const, findingId: 'F9' }, { spanId: 'T002', status: 'ok' as const }]
      expect(validarLigados(parecer({ changedSpanChecks: outro })).join('\n')).toMatch(/T001 com status "finding"/)
      // T002 não tem finding anterior: o ID de outro trecho não vale lá.
      const trocado = [{ spanId: 'T001', status: 'finding' as const, findingId: 'R1' }, { spanId: 'T002', status: 'finding' as const, findingId: 'R1' }]
      expect(validarLigados(parecer({ changedSpanChecks: trocado })).join('\n')).toMatch(/T002 com status "finding"/)
    })

    it('a ligação feita pelo motor usa a citação do parecer anterior no texto-base', () => {
      const ligados = vincularFindingsAosTrechos(trechos, [{ id: 'R1', evidence: { kind: 'candidate', quote: 'linha dois com defeito' } }], base, novo)
      expect(ligados[0]!.findings).toEqual(['R1'])
      expect(ligados[1]!.findings).toEqual([])
    })
  })
})

describe('auditoria cega 3, E1: cobertura de cenas e fecho de resolutions', () => {
  const comCenas = (p: Parecer, cenas: string[], requiredAnteriores?: string[]) =>
    validarParecer({ parecer: p, capitulo: 'P02', candidato, dossie, acumulada: vazio, trechos: [], cenas, requiredAnteriores })
  const cob = (...ids: string[]) => ids.map((id) => ({ id, covered: true }))

  it('com cenas declaradas, sceneCoverage ausente, vazio, incompleto, com sobra ou repetido é recusado, e o exato passa', () => {
    const { sceneCoverage: _x, ...semCampo } = parecer()
    expect(comCenas(semCampo as Parecer, ['S1', 'S2'])[0]).toMatch(/sceneCoverage precisa listar exatamente.*faltam: S1, S2/)
    expect(comCenas(parecer({ sceneCoverage: [] }), ['S1', 'S2'])[0]).toMatch(/faltam: S1, S2/)
    expect(comCenas(parecer({ sceneCoverage: cob('S1') }), ['S1', 'S2'])[0]).toMatch(/faltam: S2/)
    expect(comCenas(parecer({ sceneCoverage: cob('S1', 'S2', 'S9') }), ['S1', 'S2'])[0]).toMatch(/não são do capítulo: S9/)
    expect(comCenas(parecer({ sceneCoverage: cob('S1', 'S1', 'S2') }), ['S1', 'S2'])[0]).toMatch(/repetidas: S1/)
    expect(comCenas(parecer({ sceneCoverage: cob('S2', 'S1') }), ['S1', 'S2'])).toEqual([])
  })

  it('sem cenas declaradas, sceneCoverage continua opcional', () => {
    expect(comCenas(parecer({ sceneCoverage: [] }), [])).toEqual([])
    expect(validar(parecer({ sceneCoverage: undefined }))).toEqual([])
  })

  it('na reauditoria, todo required anterior precisa estar em resolutions; sem eles não há exigência', () => {
    expect(comCenas(parecer({ resolutions: [{ findingId: 'F1', status: 'resolved' }] }), [], ['F1', 'F2'])[0]).toMatch(/resolutions precisa registrar.*faltam: F2/)
    expect(comCenas(parecer(), [], ['F1'])[0]).toMatch(/faltam: F1/)
    // "pass" exige todas resolved (regra do Bun, politica.js:3501).
    expect(comCenas(parecer({ resolutions: [{ findingId: 'F1', status: 'resolved' }, { findingId: 'F2', status: 'resolved' }] }), [], ['F1', 'F2'])).toEqual([])
    expect(comCenas(parecer(), [], [])).toEqual([])
  })
})

describe('validarParecer: revelações (quem sabe o quê)', () => {
  const fato = { id: 'F-1', status: 'active' as const, statement: 's', quote: 'a porta aberta' }
  it('aceita revelação de fato novo do capítulo com citação literal', () => {
    const p = parecer({ continuity: { summary: 'r', facts: [fato], openThreads: [], revelacoes: [{ factId: 'F-1', quem: ['Dora'], quote: 'Segunda linha' }] } })
    expect(validar(p)).toEqual([])
  })
  it('recusa revelação com citação fora do capítulo e de fato desconhecido', () => {
    const p = parecer({
      continuity: {
        summary: 'r',
        facts: [fato],
        openThreads: [],
        revelacoes: [
          { factId: 'F-1', quem: ['Dora'], quote: 'trecho que não existe' },
          { factId: 'F-9', quem: ['Dora'], quote: 'Primeira linha' },
        ],
      },
    })
    const erros = validar(p).join('\n')
    expect(erros).toContain('revelação de F-1')
    expect(erros).toContain('F-9')
  })
})

describe('regras do Bun no parecer (politica.js:3309-3521 e 3589-3606)', () => {
  it('basis: initial só na primeira auditoria (salvo optional), unresolved só de required anterior', () => {
    expect(validar(parecer({ verdict: 'revise', findings: [achado('F1', 'o objeto na mesa', { basis: 'critical_existing' })] })).join('\n')).toMatch(/primeira auditoria só admite basis "initial"/)
    const base = candidato
    const reaud = (p: Parecer, anteriores: string[] = []) => validarParecer({ parecer: p, capitulo: 'P02', candidato, dossie, acumulada: vazio, trechos: [], base, requiredAnteriores: anteriores })
    expect(reaud(parecer({ verdict: 'revise', findings: [achado('F2', 'o objeto na mesa')] })).join('\n')).toMatch(/reauditoria não admite basis "initial"/)
    expect(reaud(parecer({ verdict: 'pass', findings: [achado('F2', 'o objeto na mesa', { severity: 'optional' })] }))).toEqual([])
    expect(reaud(parecer({ verdict: 'revise', findings: [achado('F9', 'o objeto na mesa', { basis: 'unresolved' })], resolutions: [{ findingId: 'F1', status: 'unresolved' }] }), ['F1']).join('\n')).toMatch(/unresolved" só vale[\s\S]*sem o finding reapresentado/)
    expect(reaud(parecer({ verdict: 'revise', findings: [achado('F1', 'o objeto na mesa', { basis: 'unresolved' })], resolutions: [{ findingId: 'F1', status: 'unresolved' }] }), ['F1'])).toEqual([])
    expect(reaud(parecer({ verdict: 'pass', resolutions: [{ findingId: 'F1', status: 'unresolved' }] }), ['F1']).join('\n')).toMatch(/pass" exige todas as resolutions/)
    expect(reaud(parecer({ verdict: 'revise', findings: [achado('F3', 'o objeto na mesa', { basis: 'critical_existing' })] })).join('\n')).toMatch(/critical_existing" exige/)
  })

  it('authority_conflict e scope exigem required e blocked; blocked exige um deles', () => {
    const conflito = { ...achado('F1', 'x'), evidence: { kind: 'authority_conflict' as const, sources: ['CANON', 'plano'] } }
    expect(validar(parecer({ verdict: 'revise', findings: [conflito] })).join('\n')).toMatch(/authority_conflict exige veredito "blocked"/)
    expect(validar(parecer({ verdict: 'blocked', findings: [conflito] }))).toEqual([])
    expect(validar(parecer({ verdict: 'blocked', findings: [achado('F1', 'o objeto na mesa')] })).join('\n')).toMatch(/blocked" exige/)
    const escopo = { ...achado('F2', 'x'), evidence: { kind: 'scope' as const } }
    expect(validar(parecer({ verdict: 'blocked', findings: [escopo] })).join('\n')).toMatch(/scope só admite category "scope"/)
  })

  it('compromisso no formato A-<capítulo>-<n>, sem repetir', () => {
    const c = { id: 'A-P02-1', quem: 'q', oque: 'o', quando: 'q', onde: 'o', quote: 'Segunda linha', status: 'open' as const }
    const com = (commitments: (typeof c)[]) => validar(parecer({ continuity: { summary: 'r', facts: [], openThreads: [], commitments } })).join('\n')
    expect(com([{ ...c, id: 'compromisso-1' }])).toMatch(/fora do formato A-<capítulo>-<n>/)
    expect(com([c, c])).toMatch(/Compromisso repetido/)
    expect(com([{ ...c, onde: ' ' }])).toMatch(/sem onde/)
  })
})

// Achado 1 da auditoria contra o Bun (06/12/2026): no P01 real, a rodada-04 tinha 8 fatos e 4 fios, a reauditoria
// devolveu só o delta do patch (rodada-06: 0 e 0) e o continuidade.json aceitou o vazio. No Bun a continuidade é a do
// texto final inteiro (agents/autonovel-auditor.md:379, entrega.js:218-222).
describe('continuidade integral na reauditoria', () => {
  const fato = { id: 'F-1', status: 'active' as const, statement: 's', quote: 'a porta aberta' }
  const fio = { id: 'T-1', status: 'open' as const, description: 'd', evidence: 'Primeira linha' }
  const anterior = { summary: 'r', facts: [fato], openThreads: [fio] }
  const reauditar = (continuity: Parecer['continuity'], continuidadeAnterior = anterior) =>
    validarParecer({ parecer: parecer({ continuity }), capitulo: 'P02', candidato, dossie, acumulada: vazio, trechos: [], base: candidato, requiredAnteriores: [], continuidadeAnterior }).join('\n')

  it('recusa reauditoria que zera os fatos ou os fios que a rodada anterior tinha', () => {
    expect(reauditar({ summary: 'r', facts: [], openThreads: [] })).toMatch(/fatos.*zer|zer.*fatos/i)
    expect(reauditar({ summary: 'r', facts: [fato], openThreads: [] })).toMatch(/fios.*zer|zer.*fios/i)
    expect(reauditar({ summary: 'r', facts: [], openThreads: [fio] })).toMatch(/fatos/i)
  })

  it('aceita a reauditoria que repete o delta inteiro, e a que já vinha sem fatos ou fios', () => {
    expect(reauditar({ summary: 'r', facts: [fato], openThreads: [fio] })).toBe('')
    expect(reauditar({ summary: 'r', facts: [], openThreads: [] }, { summary: 'r', facts: [], openThreads: [] })).toBe('')
  })
})

// Segunda auditoria contra o Bun, achado 5a: só o zeramento total era recusado. Uma queda parcial (de 8 para 1 fato) e o
// compromisso que some (P02 real: de 1 para 0) passavam. Item da rodada anterior cuja citação continua no capítulo tem
// que reaparecer (mesmo ID); só sai quando o texto que o estabelecia saiu do capítulo.
describe('continuidade integral item a item (segunda auditoria, achado 5a)', () => {
  const texto = 'Primeira linha do capítulo.\nSegunda linha, com o objeto na mesa.\nTerceira linha, a porta aberta.'
  const f1 = { id: 'F-1', status: 'active' as const, statement: 's', quote: 'a porta aberta' }
  const f2 = { id: 'F-2', status: 'active' as const, statement: 's', quote: 'o objeto na mesa' }
  const fio = { id: 'T-1', status: 'open' as const, description: 'd', evidence: 'Primeira linha' }
  const comp = { id: 'A-P02-1', quem: 'q', oque: 'o', quando: 'q', onde: 'o', quote: 'Segunda linha', status: 'open' as const }
  const rev = { factId: 'F-1', quem: ['Lior'], quote: 'a porta aberta' }
  const anterior = { summary: 'r', facts: [f1, f2], openThreads: [fio], commitments: [comp], revelacoes: [rev] }
  const reauditar = (continuity: Parecer['continuity'], candidatoAtual = texto) =>
    validarParecer({ parecer: parecer({ continuity }), capitulo: 'P02', candidato: candidatoAtual, dossie, acumulada: vazio, trechos: [], base: texto, requiredAnteriores: [], continuidadeAnterior: anterior }).join('\n')

  it('recusa a queda parcial de fatos, o compromisso e a revelação que somem com a citação ainda no capítulo', () => {
    const erros = reauditar({ summary: 'r', facts: [f1], openThreads: [fio] })
    expect(erros).toMatch(/F-2/)
    expect(erros).toMatch(/A-P02-1/)
    expect(erros).toMatch(/revelação.*F-1|F-1.*revelação/)
  })

  it('aceita o delta inteiro e a saída do item cujo texto deixou o capítulo', () => {
    expect(reauditar({ summary: 'r', facts: [f1, f2], openThreads: [fio], commitments: [comp], revelacoes: [rev] })).toBe('')
    const semObjeto = 'Primeira linha do capítulo.\nSegunda linha, vazia.\nTerceira linha, a porta aberta.'
    expect(reauditar({ summary: 'r', facts: [f1], openThreads: [fio], commitments: [comp], revelacoes: [rev] }, semObjeto)).toBe('')
  })
})

describe('regression e critical_existing contra os trechos alterados (segunda auditoria, achado 5b)', () => {
  const base = 'linha um\nlinha dois com defeito\nlinha três'
  const novo = 'linha um\nlinha dois corrigida\nlinha três'
  const trechos = buildChangedSpans(base, novo)
  const reaud = (p: Parecer) => validarParecer({ parecer: p, capitulo: 'P02', candidato: novo, dossie, acumulada: vazio, base, trechos, requiredAnteriores: [] }).join('\n')

  it('regression tem que tocar um trecho alterado', () => {
    const fora = achado('F1', 'linha três', { basis: 'regression', reason: 'r', comparison: [{ quote: 'linha um' }] })
    expect(reaud(parecer({ verdict: 'revise', findings: [fora], changedSpanChecks: [{ spanId: 'T001', status: 'ok' }] }))).toMatch(/F1.*regression.*trecho alterado/)
    const dentro = achado('F1', 'linha dois corrigida', { basis: 'regression', reason: 'r', comparison: [{ quote: 'linha dois com defeito' }] })
    expect(reaud(parecer({ verdict: 'revise', findings: [dentro], changedSpanChecks: [{ spanId: 'T001', status: 'finding', findingId: 'F1' }] }))).toBe('')
  })

  it('critical_existing não pode tocar um trecho alterado (use regression)', () => {
    const tocando = achado('F1', 'linha dois corrigida', { basis: 'critical_existing', evidence: { kind: 'candidate', quote: 'linha dois corrigida', criterion: 'VOZ' } })
    expect(reaud(parecer({ verdict: 'revise', findings: [tocando], changedSpanChecks: [{ spanId: 'T001', status: 'finding', findingId: 'F1' }] }))).toMatch(/F1.*trecho alterado.*regression/)
    const fora = achado('F1', 'linha três', { basis: 'critical_existing', evidence: { kind: 'candidate', quote: 'linha três', criterion: 'VOZ' } })
    expect(reaud(parecer({ verdict: 'revise', findings: [fora], changedSpanChecks: [{ spanId: 'T001', status: 'ok' }] }))).toBe('')
  })
})
