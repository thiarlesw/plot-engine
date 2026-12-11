import { describe, expect, it, vi } from 'vitest'
import { acumularContinuidade, formatarContinuidadeCompacta, projetarContinuidade, type CapituloAceito } from '../src/livro/continuidade'
import { fundirPareceres, limitarAchadosVoz, normalizarPrefixoAchados, parecerFactualSchema, parecerVozSchema } from '../src/livro/parecer'
import {
  dossieParaAuditorFactual,
  dossieParaAuditorVoz,
  dossieParaEscritor,
  limparVozParaEscrita,
  pedidoAuditorFactual,
  pedidoAuditorVoz,
  pedidoEscritorAgente,
} from '../src/livro/pedidos'
import { validarParecerFactual, validarParecerVoz } from '../src/livro/validacao'
import { instrucoesAuditorFactual } from '../src/papeis/auditor-factual'
import { instrucoesAuditorVoz } from '../src/papeis/auditor-voz'
import { instrucoesEscritor } from '../src/papeis/escritor'

const aceitos: CapituloAceito[] = [
  {
    chapterId: 'P01',
    order: 1,
    continuity: {
      summary: 'Remi visita Caio.',
      facts: [{ id: 'F-P01-1', status: 'active', statement: 'O caderno tem o desenho da rocha.', quote: 'caderno de campo' }],
      openThreads: [{ id: 'T-P01-1', status: 'open', description: 'Homem do corredor.', evidence: 'mãos enormes' }],
    },
  },
]

const concepcaoLonga = `# Concepção\n\n${'Bloco geral longo de concepção. '.repeat(700)}`

const dossieExemplo = [
  '# Capítulo\n\nID: P02\nTítulo: Cap 02\nNarrador: Remi\nIdioma do livro: pt-BR\nSeções da voz só para revisão: ["Checagem entre cenas", "Vigilância Remi"]\nPersonagens conhecidos: Remi Costa, Lior Mendes\nCenas previstas (sceneId): s1.',
  '# VOZ\n\nVOZ-REMI-RESTRICOES\n\n4. Fora da prosa: "mal sabia eu".\n\n### Checagem entre cenas\n\nPara quem avalia: checar lista longa.\n\n<!-- arquivo: voz/VIGILANCIA_REMI.md -->\n\n# Vigilância Remi\n\nNa revisão procurar muletas.',
  '# Exemplos de referência da voz\n\nTRECHO-ANCORA-DA-VOZ',
  '# Referências de revisão\n\nLISTA-VIGILANCIA-REVISAO',
  '# CANON\n\nCANON-MUNDO-DO-CAIS\n\n## Personagens\n\n- **Remi Costa** (P)\n  - Instrutor de navegação.\n- **Lior Mendes** (L)\n  - Capitão do cais.\n\n## O navio\n\nAurora.',
  `# Planejamento do livro: planejamento/LIVRO.md\n\nARCO-DO-LIVRO`,
  `# Plano: planejamento/CONCEPCAO.md\n\n${concepcaoLonga}`,
  '# Plano: planejamento/CENAS.md (### Capítulo 02 (P02))\n\nCENAS-DO-P02',
  '# Plano: planejamento/LEDGER.md (### Capítulo 02 (P02)) [papel: ledger]\n\nLEDGER-DO-P02',
  '# Plano: planejamento/REGRAS-DO-LIVRO.md [papel: rules]\n\nREGRAS-DO-LIVRO-TEXTO',
  `# CONTINUIDADE aceita até o capítulo anterior\n\n${formatarContinuidadeCompacta(projetarContinuidade(aceitos, 2))}`,
  '# Memória da história preparada para este capítulo\n\nPAGINAS-DE-MEMORIA',
  '# Lembretes (operacionais, não são base de achado)\n\n- Fio parado',
  '# Ecos de capítulos anteriores\n\nECO-P01',
  '# Final do capítulo anterior (P01), já aceito\n\nFINAL-ANTERIOR-P01',
  '# Final do último capítulo aceito do mesmo narrador (P01, Remi)\n\nFINAL-MESMO-NARRADOR',
  '# Próximo capítulo planejado\n\nPROXIMO-P03',
].join('\n\n')

describe('especialização de auditores (factual + voz) e prompts enxutos', () => {
  it('prompts dos especialistas respeitam fronteiras e escritor evita lista global de ruídos', () => {
    expect(instrucoesEscritor).not.toContain('zumbido de uma lâmpada fluorescente')
    expect(instrucoesEscritor).not.toContain('temperatura da maçaneta')
    expect(instrucoesEscritor).not.toContain('ar-condicionado')
    expect(instrucoesEscritor).not.toContain('bipe')

    expect(instrucoesAuditorFactual).toMatch(/^# Auditor factual$/m)
    expect(instrucoesAuditorFactual).toContain('FORA DO SEU ESCOPO')
    expect(instrucoesAuditorFactual).toContain('F-')

    expect(instrucoesAuditorVoz).toMatch(/^# Auditor de voz$/m)
    expect(instrucoesAuditorVoz).toContain('Leave slack')
    expect(instrucoesAuditorVoz).toContain('no máximo 6 achados `required`')
    expect(instrucoesAuditorVoz).toContain('ruído de fundo óbvio de enchimento')
    expect(instrucoesAuditorVoz).not.toContain('tique-taque')
    expect(instrucoesAuditorVoz).not.toContain('ar-condicionado')
    expect(instrucoesAuditorVoz).toContain('V-')
  })

  it('especializa e estabiliza dossieParaEscritor, dossieParaAuditorFactual e dossieParaAuditorVoz', () => {
    const dEsc = dossieParaEscritor(dossieExemplo)
    expect(dEsc).toContain('VOZ-REMI-RESTRICOES')
    expect(dEsc).toContain('TRECHO-ANCORA-DA-VOZ')
    expect(dEsc).toContain('CANON-MUNDO-DO-CAIS')
    expect(dEsc).toContain('CENAS-DO-P02')
    expect(dEsc).not.toContain('LEDGER-DO-P02')
    expect(dEsc).not.toContain('PROXIMO-P03')
    expect(dEsc).not.toContain('# Próximo capítulo planejado')
    expect(dEsc).not.toContain('Bloco geral longo de concepção')
    expect(dEsc).not.toContain('Para quem avalia: checar lista longa')
    expect(dEsc).not.toContain('Na revisão procurar muletas')
    expect(dEsc).not.toContain('LISTA-VIGILANCIA-REVISAO')
    // # VOZ e # Exemplos de referência da voz vão para o fim do dossiê do escritor, logo antes do pedido
    const idxCanon = dEsc.indexOf('# CANON')
    const idxFinal = dEsc.indexOf('# Final do último capítulo aceito')
    const idxVoz = dEsc.indexOf('# VOZ')
    const idxExemplos = dEsc.indexOf('# Exemplos de referência da voz')
    expect(idxCanon).toBeGreaterThan(-1)
    expect(idxVoz).toBeGreaterThan(idxFinal)
    expect(idxExemplos).toBeGreaterThan(idxVoz)
    expect(limparVozParaEscrita('# VOZ\n\nA\n\n### Checagem entre cenas\n\nB\n\n# Vigilância\n\nNa revisão X', ['Checagem entre cenas', 'Vigilância'])).toBe('# VOZ\n\nA')
    // Sem títulos declarados pelo livro, nada sai da voz — o motor não conhece título de projeto.
    expect(limparVozParaEscrita('# VOZ\n\nA\n\n### Checagem entre cenas\n\nB')).toBe('# VOZ\n\nA\n\n### Checagem entre cenas\n\nB')
    expect(pedidoEscritorAgente('/tmp/pasta-agente')).toContain('/tmp/pasta-agente/dossie.md')

    const dFact = dossieParaAuditorFactual(dossieExemplo)
    expect(dFact).toContain('CANON-MUNDO-DO-CAIS')
    expect(dFact).toContain('CENAS-DO-P02')
    expect(dFact).toContain('LEDGER-DO-P02')
    expect(dFact).toContain('PAGINAS-DE-MEMORIA')
    expect(dFact).toContain('FINAL-ANTERIOR-P01')
    expect(dFact).not.toContain('VOZ-REMI-RESTRICOES')
    expect(dFact).not.toContain('FINAL-MESMO-NARRADOR')
    expect(dFact).not.toContain('PROXIMO-P03')

    const dVoz = dossieParaAuditorVoz(dossieExemplo)
    expect(dVoz).toContain('VOZ-REMI-RESTRICOES')
    expect(dVoz).toContain('Para quem avalia: checar lista longa')
    expect(dVoz).toContain('Na revisão procurar muletas')
    expect(dVoz).toContain('LISTA-VIGILANCIA-REVISAO')
    expect(dVoz).toContain('REGRAS-DO-LIVRO-TEXTO')
    expect(dVoz).toContain('FINAL-MESMO-NARRADOR')
    expect(dVoz).toContain('# Ficha do narrador (CANON)')
    expect(dVoz).toContain('Instrutor de navegação.')
    expect(dVoz).not.toContain('Capitão do cais.')
    expect(dVoz).not.toContain('Aurora.')
    expect(dVoz).not.toContain('CANON-MUNDO-DO-CAIS')
    expect(dVoz).not.toContain('F-P01-1')
    expect(dVoz).not.toContain('PAGINAS-DE-MEMORIA')
    expect(dVoz).not.toContain('CENAS-DO-P02')

    // Fallback: sem ficha pelo nome do narrador no CANON, nenhuma ficha vai (o auditor de voz não
    // recebe o CANON inteiro) e avisa no log — nenhum título de seção do projeto é exigido para achar a ficha.
    const avisos: string[] = []
    const spyWarn = vi.spyOn(console, 'warn').mockImplementation((msg: unknown) => {
      avisos.push(String(msg))
    })
    try {
      const dVozFallback = dossieParaAuditorVoz(dossieExemplo.replace('Narrador: Remi', 'Narrador: Outro'))
      expect(dVozFallback).not.toContain('# Ficha do narrador (CANON)')
      expect(dVozFallback).not.toContain('Capitão do cais.')
      expect(dVozFallback).not.toContain('Aurora.')

      const dVozSemPers = dossieParaAuditorVoz(dossieExemplo.replace(/## Personagens[\s\S]*?(?=## O navio)/u, ''))
      expect(dVozSemPers).not.toContain('# Ficha do narrador (CANON)')
      expect(dVozSemPers).not.toContain('CANON-MUNDO-DO-CAIS')
      expect(dVozSemPers).not.toContain('Aurora.')

      expect(avisos.some((a) => a.includes('Outro'))).toBe(true)
      expect(avisos.some((a) => a.includes('não encontrada no CANON'))).toBe(true)
    } finally {
      spyWarn.mockRestore()
    }

    // Dossiê vem no topo (imutável entre rodadas para maximizar acerto no cache)
    const pVozInicial = pedidoAuditorVoz(dossieExemplo, 'Texto candidato com ar-condicionado.', undefined)
    const pVozReauditoria = pedidoAuditorVoz(dossieExemplo, 'Texto revisado.', [
      { id: 'V-01', severity: 'required', basis: 'initial', evidence: { kind: 'candidate', quote: 'ar-condicionado' }, issue: 'x', instruction: 'y' },
    ])
    const cortePrefixo = '# Exemplos de prosa'
    const pref1 = pVozInicial.slice(0, pVozInicial.indexOf('\n\n# Triagem mecânica'))
    const pref2 = pVozReauditoria.slice(0, pVozReauditoria.indexOf('\n\n# Triagem mecânica'))
    expect(pref1).toBe(pref2)
    expect(pref1).toContain('Instrutor de navegação.')
    expect(pref1).not.toContain(cortePrefixo) // dossiê exemplo não tem exemplos? apenas garante estabilidade do cabeçalho
    expect(pVozInicial).toContain('ar-condicionado')
    expect(pedidoAuditorFactual(dossieExemplo, 'Texto.', undefined)).toContain('CANON-MUNDO-DO-CAIS')
  })

  it('fundirPareceres normaliza prefixos F-/V-, mescla spans e calcula veredito final', () => {
    const f = parecerFactualSchema.parse({
      chapterId: 'P02',
      verdict: 'pass',
      findings: [{ id: '01', severity: 'optional', basis: 'initial', evidence: { kind: 'candidate', quote: 't1' }, issue: 'i1', instruction: 'd1' }],
      resolutions: [],
      sceneCoverage: [{ id: 's1', covered: true }],
    })
    const v = parecerVozSchema.parse({
      chapterId: 'P02',
      verdict: 'revise',
      findings: [{ id: '01', severity: 'required', basis: 'initial', evidence: { kind: 'candidate', quote: 't2' }, issue: 'i2', instruction: 'd2' }],
      resolutions: [],
    })
    const fundido = fundirPareceres(f, v)
    expect(fundido.verdict).toBe('revise')
    expect(fundido.findings.map((x) => x.id)).toEqual(['F-01', 'V-01'])
    expect(fundido.sceneCoverage).toEqual([{ id: 's1', covered: true }])
    expect(fundido.continuity.facts).toEqual([])

    // Teto rígido em código para Auditor de voz: máx 6 required (priorizando unresolved) e 2 optional
    const excessivo = parecerVozSchema.parse({
      chapterId: 'P02',
      verdict: 'revise',
      findings: [
        ...Array.from({ length: 7 }, (_, i) => ({
          id: `V-0${i + 1}`,
          severity: 'required' as const,
          basis: i === 6 ? ('unresolved' as const) : ('initial' as const),
          evidence: { kind: 'candidate' as const, quote: `trecho-${i}` },
          issue: `req-${i}`,
          instruction: 'corrigir',
        })),
        ...Array.from({ length: 4 }, (_, i) => ({
          id: `V-1${i}`,
          severity: 'optional' as const,
          basis: 'initial' as const,
          evidence: { kind: 'candidate' as const, quote: `opt-${i}` },
          issue: `opt-${i}`,
          instruction: 'opcional',
        })),
      ],
      resolutions: [],
    })
    const limitado = limitarAchadosVoz(excessivo)
    expect(limitado.findings.filter((f) => f.severity === 'required')).toHaveLength(6)
    expect(limitado.findings.filter((f) => f.severity === 'optional')).toHaveLength(2)
    expect(limitado.findings.some((f) => f.id === 'V-07')).toBe(true)

    // Achados de recitacao, deriva_registro e tique_ficha nunca são cortados pelo teto
    const comPrioritarios = parecerVozSchema.parse({
      chapterId: 'P02',
      verdict: 'revise',
      findings: [
        ...Array.from({ length: 4 }, (_, i) => ({
          id: `V-G${i + 1}`,
          severity: 'required' as const,
          basis: 'initial' as const,
          category: 'voice',
          evidence: { kind: 'candidate' as const, quote: `geral-${i}` },
          issue: `geral-${i}`,
          instruction: 'corrigir',
        })),
        { id: 'V-REC-1', severity: 'required' as const, basis: 'initial' as const, category: 'recitacao', evidence: { kind: 'candidate' as const, quote: 'rec-1' }, issue: 'rec', instruction: 'cortar' },
        { id: 'V-REC-2', severity: 'required' as const, basis: 'initial' as const, category: 'recitacao', evidence: { kind: 'candidate' as const, quote: 'rec-2' }, issue: 'rec', instruction: 'cortar' },
        { id: 'V-REC-3', severity: 'required' as const, basis: 'initial' as const, category: 'recitacao', evidence: { kind: 'candidate' as const, quote: 'rec-3' }, issue: 'rec', instruction: 'cortar' },
        { id: 'V-DER-1', severity: 'required' as const, basis: 'initial' as const, category: 'deriva_registro', evidence: { kind: 'candidate' as const, quote: 'der-1' }, issue: 'der', instruction: 'corrigir' },
        { id: 'V-DER-2', severity: 'required' as const, basis: 'initial' as const, category: 'deriva_registro', evidence: { kind: 'candidate' as const, quote: 'der-2' }, issue: 'der', instruction: 'corrigir' },
        { id: 'V-TIQ-1', severity: 'required' as const, basis: 'initial' as const, category: 'tique_ficha', evidence: { kind: 'candidate' as const, quote: 'tiq-1' }, issue: 'tiq', instruction: 'cortar' },
        { id: 'V-TIQ-2', severity: 'required' as const, basis: 'initial' as const, category: 'tique_ficha', evidence: { kind: 'candidate' as const, quote: 'tiq-2' }, issue: 'tiq', instruction: 'cortar' },
      ],
      resolutions: [],
    })
    const limitadoComPrioritarios = limitarAchadosVoz(comPrioritarios)
    const idsMantidos = limitadoComPrioritarios.findings.map((f) => f.id)
    for (const obrigatorio of ['V-REC-1', 'V-REC-2', 'V-REC-3', 'V-DER-1', 'V-DER-2', 'V-TIQ-1', 'V-TIQ-2']) {
      expect(idsMantidos).toContain(obrigatorio)
    }
    expect(idsMantidos).toHaveLength(7)
  })

  it('validarParecerFactual e validarParecerVoz validam seus respectivos escopos e categorias de voz', () => {
    const f = normalizarPrefixoAchados(
      parecerFactualSchema.parse({
        chapterId: 'P02',
        verdict: 'pass',
        findings: [],
        resolutions: [],
        sceneCoverage: [{ id: 's1', covered: true }],
      }),
      'F-',
    )
    const v = normalizarPrefixoAchados(
      parecerVozSchema.parse({
        chapterId: 'P02',
        verdict: 'revise',
        findings: [
          { id: 'V-01', severity: 'required', basis: 'initial', category: 'recitacao', evidence: { kind: 'candidate', quote: 'ronco do ar' }, issue: 'recitação', instruction: 'corte' },
          { id: 'V-02', severity: 'required', basis: 'initial', category: 'deriva_registro', evidence: { kind: 'candidate', quote: 'terço final' }, issue: 'deriva', instruction: 'reescreva' },
          { id: 'V-03', severity: 'required', basis: 'initial', category: 'tique_ficha', evidence: { kind: 'candidate', quote: 'gorro' }, issue: 'tique', instruction: 'reduza' },
        ],
        resolutions: [],
      }),
      'V-',
    )
    const acumulada = acumularContinuidade(aceitos, { antesDaOrdem: 2 })
    const texto = 'Trecho ronco do ar ok; terço final e gorro.'
    expect(validarParecerFactual({ parecer: f, capitulo: 'P02', candidato: texto, dossie: dossieExemplo, acumulada, trechos: [], cenas: ['s1'] })).toEqual([])
    expect(validarParecerVoz({ parecer: v, capitulo: 'P02', candidato: texto, dossie: dossieExemplo, acumulada, trechos: [] })).toEqual([])

    const catInvalida = parecerVozSchema.parse({
      chapterId: 'P02',
      verdict: 'revise',
      findings: [{ id: 'V-01', severity: 'required', basis: 'initial', category: 'recitação', evidence: { kind: 'candidate', quote: 'ronco do ar' }, issue: 'x', instruction: 'y' }],
      resolutions: [],
    })
    expect(validarParecerVoz({ parecer: catInvalida, capitulo: 'P02', candidato: texto, dossie: dossieExemplo, acumulada, trechos: [] }).join('\n')).toMatch(/category "recitação" inválida/)

    const semTetoComoOptional = parecerVozSchema.parse({
      chapterId: 'P02',
      verdict: 'pass',
      findings: [{ id: 'V-01', severity: 'optional', basis: 'initial', category: 'tique_ficha', evidence: { kind: 'candidate', quote: 'gorro' }, issue: 'x', instruction: 'y' }],
      resolutions: [],
    })
    expect(validarParecerVoz({ parecer: semTetoComoOptional, capitulo: 'P02', candidato: texto, dossie: dossieExemplo, acumulada, trechos: [] }).join('\n')).toMatch(/exige severity "required"/)
  })
})
