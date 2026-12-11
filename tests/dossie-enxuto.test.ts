import { describe, expect, it } from 'vitest'
import { formatarContinuidadeCompacta, projetarContinuidade, type CapituloAceito } from '../src/livro/continuidade'
import type { Achado } from '../src/livro/parecer'
import { dividirSecoesDoDossie, dossieParaReauditoria, dossieParaRevisor, pedidoRegistrador, pedidoRevisor } from '../src/livro/pedidos'

const aceitos: CapituloAceito[] = [
  {
    chapterId: 'P01',
    order: 1,
    continuity: {
      summary: 'Remi embarca e conhece Mendes.',
      facts: [
        { id: 'F-P01-1', status: 'active', statement: 'Mendes guarda a chave do freezer.', quote: 'guardou a chave', kind: 'objeto' },
        { id: 'F-P01-2', status: 'active', statement: 'O navio saiu da Ilha das Cobras.', quote: 'Ilha das Cobras', kind: 'mundo' },
      ],
      openThreads: [{ id: 'T-P01-1', status: 'open', description: 'Quem sabotou o freezer.', evidence: 'plugue no chão' }],
      commitments: [{ id: 'A-P01-1', quem: 'Sílvia', oque: 'abrir o freezer', quando: 'de manhã', onde: 'laboratório', quote: 'qualquer hora', status: 'open' }],
    },
  },
  {
    chapterId: 'P02',
    order: 2,
    continuity: {
      summary: 'Chegada à ilha Livingston.',
      facts: [],
      openThreads: [],
      revelacoes: [{ factId: 'F-P01-1', quem: ['Leal'], quote: 'Leal viu a chave' }],
    },
  },
]

const concepcaoGrande = `# Concepção\n\n${'Texto longo de concepção. '.repeat(900)}`

function montarDossieSintetico(): string {
  const cont = formatarContinuidadeCompacta(projetarContinuidade(aceitos, 3))
  return [
    '# Capítulo\n\nID: P03\nTítulo: Teste\nIdioma do livro: pt-BR\nCenas: plano inteiro.',
    '# VOZ\n\nVOZ-REGRAS-OBRIGATORIAS',
    '# CANON\n\nCANON-MUNDO-E-PERSONAGENS',
    '# Planejamento do livro: planejamento/LIVRO.md\n\nARCO-GLOBAL',
    `# Plano: planejamento/CONCEPCAO.md\n\n${concepcaoGrande}`,
    '# Plano: planejamento/MAPA.md (### Capítulo 03 (P03))\n\nPLANO-DO-CAPITULO-P03',
    '# Plano: planejamento/REGRAS-DO-LIVRO.md\n\nREGRAS-DA-VOZ-DO-LIVRO',
    `# CONTINUIDADE aceita até o capítulo anterior\n\n${cont}`,
    '# Memória da história preparada para este capítulo\n\nMEMORIA-PREPARADA',
    '# Lembretes (operacionais, não são base de achado)\n\n- Fio parado T-P01-1',
    '# Ecos de capítulos anteriores\n\nECO-DO-P01',
    '# Final do capítulo anterior (P02), já aceito\n\nFINAL-P02',
    '# Final do último capítulo aceito do mesmo narrador (P01, Remi)\n\nFINAL-P01',
    '# Próximo capítulo planejado\n\nPROXIMO-CAPITULO-P04',
  ].join('\n\n')
}

const achadoComId = (issue: string): Achado => ({
  id: 'R1',
  severity: 'required',
  basis: 'initial',
  evidence: { kind: 'candidate', quote: 'trecho' },
  issue,
  instruction: 'corrija',
})

describe('dossiê enxuto sem perda de qualidade', () => {
  it('formatarContinuidadeCompacta preserva 100% dos resumos, fatos, sabem, fios e compromissos sendo menor que JSON pretty', () => {
    const proj = projetarContinuidade(aceitos, 3)
    const compacta = formatarContinuidadeCompacta(proj)
    expect(compacta.length).toBeLessThan(JSON.stringify(proj, null, 2).length)
    expect(compacta).toContain('## Resumos')
    expect(compacta).toContain('P01: Remi embarca e conhece Mendes.')
    expect(compacta).toContain('F-P01-1 (P01) [sabem: Leal (P02)]: Mendes guarda a chave do freezer.')
    expect(compacta).toContain('F-P01-2 (P01): O navio saiu da Ilha das Cobras.')
    expect(compacta).toContain('T-P01-1 [open, P01]: Quem sabotou o freezer.')
    expect(compacta).toContain('A-P01-1 (P01, open): Sílvia — abrir o freezer; quando: de manhã; onde: laboratório')
  })

  it('dividirSecoesDoDossie reconhece as seções de topo e dossieParaRevisor preserva resumos + IDs citados + VOZ/CANON/Memória', () => {
    const dossie = montarDossieSintetico()
    expect(dividirSecoesDoDossie(dossie).length).toBe(14)

    const enxuto = dossieParaRevisor(dossie, [achadoComId('Contradiz F-P01-1 e o fio T-P01-1.')])
    expect(enxuto).toContain('VOZ-REGRAS-OBRIGATORIAS')
    expect(enxuto).toContain('CANON-MUNDO-E-PERSONAGENS')
    expect(enxuto).toContain('PLANO-DO-CAPITULO-P03')
    expect(enxuto).toContain('REGRAS-DA-VOZ-DO-LIVRO')
    expect(enxuto).toContain('MEMORIA-PREPARADA')
    expect(enxuto).toContain('FINAL-P02')
    expect(enxuto).toContain('FINAL-P01')
    expect(enxuto).toContain('P01: Remi embarca e conhece Mendes.')
    expect(enxuto).toContain('F-P01-1 (P01)')
    expect(enxuto).toContain('T-P01-1 [open, P01]')
    // Fato antigo não citado nos achados é omitido no revisor
    expect(enxuto).not.toContain('F-P01-2 (P01)')
    expect(enxuto).not.toContain('Texto longo de concepção')
    expect(enxuto).not.toContain('ARCO-GLOBAL')
    expect(enxuto).not.toContain('Fio parado T-P01-1')
    expect(enxuto).not.toContain('ECO-DO-P01')
    expect(enxuto).not.toContain('PROXIMO-CAPITULO-P04')

    const promptRev = pedidoRevisor({
      dossie,
      candidato: 'texto trecho',
      achados: [achadoComId('Contradiz F-P01-1')],
      ids: ['R1'],
      minimoDaFaixa: 100,
      tentativa: 1,
      descartes: [],
    })
    expect(promptRev).not.toContain('Texto longo de concepção')
    expect(promptRev).toContain('F-P01-1')
  })

  it('dossieParaReauditoria mantém CONTINUIDADE completa, Memória, VOZ e CANON, removendo apenas Lembretes, Ecos, Próximo e Concepção > 15 KB', () => {
    const dossie = montarDossieSintetico()
    const reaud = dossieParaReauditoria(dossie)
    expect(reaud).toContain('F-P01-1')
    expect(reaud).toContain('F-P01-2')
    expect(reaud).toContain('T-P01-1')
    expect(reaud).toContain('MEMORIA-PREPARADA')
    expect(reaud).toContain('VOZ-REGRAS-OBRIGATORIAS')
    expect(reaud).toContain('CANON-MUNDO-E-PERSONAGENS')
    expect(reaud).not.toContain('Texto longo de concepção')
    expect(reaud).not.toContain('Fio parado T-P01-1')
    expect(reaud).not.toContain('ECO-DO-P01')
    expect(reaud).not.toContain('PROXIMO-CAPITULO-P04')
  })

  it('pedidoRegistrador usa continuidade compacta sem JSON indentado', () => {
    const proj = projetarContinuidade(aceitos, 3)
    const prompt = pedidoRegistrador({ dossie: montarDossieSintetico(), texto: 'Prosa final.', continuidadeAceita: proj })
    expect(prompt).toContain('## Resumos')
    expect(prompt).toContain('F-P01-1 (P01)')
    expect(prompt).not.toContain('"throughChapterOrder"')
  })
})
