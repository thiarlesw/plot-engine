import { describe, expect, it } from 'vitest'
import { pedidoAuditor } from '../src/livro/pedidos'
import { conferirRegistro, extrairFontesENomesDoDossie, secaoRegistro, secaoTriagemDeVoz, triagemAntiIa, triagemDeVoz, vozDoDossie } from '../src/livro/triagem'

describe('triagem mecânica de VOZ (porte de plot/voz-auditoria.js do Bun)', () => {
  it('acha literal do histórico, literal marcado na VOZ e fecho repetido', () => {
    const voz = '## Padrões para triagem de voz\n\n- `olhei pro chão` tique do narrador\n\n## Outra\n\n- `não conta` fora da seção'
    const texto = [
      'Foi então que entendi tudo.',
      '',
      'Eu olhei pro chão e não conta.',
      '',
      'Ele saiu e a porta ficou aberta atrás dele.',
      '',
      'Voltei depois e a porta ficou aberta atrás dele.',
    ].join('\n')
    const { pistas, omitidas } = triagemDeVoz(texto, [voz])
    expect(omitidas).toBe(0)
    expect(pistas).toEqual([
      { linha: 1, tipo: 'possível glosa', literal: 'foi então que entendi', anterior: null },
      { linha: 3, tipo: 'literal da VOZ', literal: 'olhei pro chão', anterior: null },
      { linha: 7, tipo: 'fecho repetido', literal: 'porta ficou aberta atrás dele', anterior: 5 },
    ])
  })

  it('extrai também literais de Fora da prosa e Vigiados em REGRAS-DO-LIVRO', () => {
    const regras = [
      '4. Fora da prosa: "pela primeira vez", "mal sabia eu".',
      '31. Vigiados: "o peso de", "palpável".',
    ].join('\n')
    const texto = 'Pela primeira vez senti um silêncio palpável na sala.'
    const { pistas } = triagemDeVoz(texto, [regras])
    expect(pistas.map((p) => p.literal)).toEqual(['pela primeira vez', 'palpável'])
  })

  it('extrai a VOZ do dossiê e a triagem entra sempre no pedido do auditor', () => {
    const dossie = '# Capítulo\n\nIdioma do livro: pt-BR\n\n# VOZ\n\n## Padrões para triagem de voz\n\n- `de repente`\n\n# CANON\n\nnada'
    expect(vozDoDossie(dossie)).toBe('## Padrões para triagem de voz\n\n- `de repente`')
    const pedido = pedidoAuditor(dossie, 'De repente ele chegou.', undefined)
    expect(pedido).toContain('# Triagem mecânica de VOZ (pistas, não achados)')
    expect(pedido).toContain('- L1: literal da VOZ — "de repente".')
    expect(pedidoAuditor(dossie, 'Ele chegou.', undefined)).toContain('Nenhuma pista literal nesta triagem')
  })
})

describe('peneira determinística anti-IA e repetição', () => {
  it('flagra ruído de fundo óbvio, repetição >= 3, "não era X, era Y", fala partida e hedges', () => {
    const texto = [
      'A goteira do ar-condicionado pingava na sala.',
      'Parei pra respirar. O ronco do ar-condicionado enchia o silêncio e os bipes subiam.',
      'O ar-condicionado gelava demais e a geladeira deu um zumbido forte.',
      'Não era exatamente medo, era alívio frio.',
      'Talvez fosse quase meio tarde quando ela pegou na maçaneta.',
      '— Entra, disse ele, sem tirar o olho do papel. — Fecha a porta.',
      '— Agora, falou ela, puxando a alça. — Sem enrolar.',
      '— Claro, respondeu ele, devagar. — Já vou.',
      '— Anda, cortou ela, firme. — Vamos.',
    ].join('\n')

    const pistas = triagemAntiIa(texto, { idioma: 'pt-BR' })
    const tipos = pistas.map((p) => p.tipo)
    expect(tipos).toContain('ruído óbvio / muleta de ambiente')
    expect(tipos).toContain('molde "não era X, era Y"')
    expect(tipos).toContain('repetição no capítulo')
    expect(tipos).toContain('excesso de fala partida pela rubrica')
    expect(tipos).toContain('hedges acumulados (janela 100 palavras)')
    expect(pistas.some((p) => p.detalhe.includes('"ar-condicionado" aparece 3×'))).toBe(true)
  })

  it('ignora ruído isolado pedido explicitamente no planoDoCapitulo, mas ainda flagra se repetir >= 3×', () => {
    const unico = 'A sala tinha ar-condicionado forte demais na entrada.'
    expect(triagemAntiIa(unico, { idioma: 'pt-BR' }).some((p) => p.detalhe.includes('ar-condicionado'))).toBe(true)
    expect(triagemAntiIa(unico, { idioma: 'pt-BR', planoDoCapitulo: 'Na UTI, o ar-condicionado gela o quarto.' }).some((p) => p.detalhe.includes('ar-condicionado'))).toBe(false)
    const repetido = [
      'O ar-condicionado gelava a entrada.',
      'Ele olhou para o ar-condicionado da parede.',
      'O ar-condicionado pingava sobre a cadeira.',
    ].join('\n')
    expect(
      triagemAntiIa(repetido, { idioma: 'pt-BR', planoDoCapitulo: 'Na UTI, o ar-condicionado gela o quarto.' }).some((p) =>
        p.detalhe.includes('"ar-condicionado" aparece 3×'),
      ),
    ).toBe(true)
  })

  it('flagra ruído ambiente repetido e as muletas de ambiente na linha certa (texto sintético)', () => {
    const texto = [
      'A sala ficava no fim do corredor.',
      'O ar-condicionado pingava sem parar.',
      'Ele esperou junto à porta fechada.',
      'O ar-condicionado gelava o quarto inteiro.',
      'Ninguém respondeu do lado de dentro.',
      'O ar-condicionado zumbia perto do teto baixo.',
      'Parei pra respirar e ouvi o ronco do motor e três bipes seguidos.',
      'O ar-condicionado desligou de uma vez.',
      'Silêncio.',
    ].join('\n')
    const secao = secaoTriagemDeVoz(texto, [], { nomesIgnorados: ['caio', 'dora'], idioma: 'pt-BR' })
    expect(secao).toContain('ruído óbvio repetido — ar-condicionado aparece 4× (L2, L4, L6, L8)')
    expect(secao).toContain('L7: ruído óbvio / muleta de ambiente — pausa "parei pra respirar"')
    expect(secao).toContain('L7: ruído óbvio / muleta de ambiente — ronco de motor/aparelho: "ronco do"')
    expect(secao).toContain('L7: ruído óbvio / muleta de ambiente — bipe de aparelho: "bipes"')
  })

  it('extrai fontes por papel declarado e nomes do cabeçalho, sem lista de ofícios nem **Quem:**', () => {
    const dossie = [
      '# Capítulo',
      '',
      'Narrador: Remi Costa',
      'Personagens conhecidos: Dora, Caio Prado',
      '**Quem:** Remi, narrador · Dora, irmã de O · o comandante',
      '',
      '# VOZ',
      '',
      'sem tique',
      '',
      '# Plano: planejamento/QUALQUER.md [papel: rules]',
      '',
      '18. Fora da prosa: "mal sabia eu".',
      '',
      '# Plano: planejamento/OUTRO.md',
      '',
      'SEM-PAPEL',
      '',
      '# CANON',
      '',
      'ok',
    ].join('\n')
    const { fontes, nomes } = extrairFontesENomesDoDossie(dossie)
    expect(fontes).toHaveLength(2)
    expect(fontes[1]).toContain('mal sabia eu')
    expect(fontes.join('\n')).not.toContain('SEM-PAPEL')
    expect(nomes).toContain('dora')
    expect(nomes).toContain('costa')
    expect(nomes).not.toContain('comandante')
    expect(nomes).not.toContain('irmã')
  })

  it('fora do português a peneira pt não roda; em pt ela roda', () => {
    const texto =
      'Não era exatamente medo, era alívio frio. O ar-condicionado pingava e o ar-condicionado gelava e o ar-condicionado zumbia perto da maçaneta.'
    expect(triagemAntiIa(texto, { idioma: 'en-US' })).toEqual([])
    expect(triagemAntiIa(texto)).toEqual([])
    expect(triagemAntiIa(texto, { idioma: 'pt' }).some((p) => p.tipo.startsWith('molde'))).toBe(true)
  })
})

describe('conferência de registro (porte de registro.js do Bun)', () => {
  const base = `${'Eu acho que tá tudo bem pra mim, né, a gente vai pro cais. '.repeat(30)}`
  const formal = `${'Eu acho que está tudo bem para mim, não é, nós vamos ao cais. '.repeat(30)}`

  it('acusa a queda do coloquial contra a base', () => {
    const r = conferirRegistro(base, formal)
    expect(r.alertas[0]).toMatchObject({ tipo: 'coloquial', queda: 100 })
    expect(r.alertas[0]!.tipo === 'coloquial' && r.alertas[0]!.formas).toContain('tá 30→0')
  })

  it('só entra no pedido com base, em pt-BR e com alerta', () => {
    expect(secaoRegistro(undefined, formal, 'pt-BR')).toBe('')
    expect(secaoRegistro(base, formal, 'en-US')).toBe('')
    expect(secaoRegistro(base, base, 'pt-BR')).toBe('')
    expect(secaoRegistro(base, formal, 'pt')).toContain('# Registro (contagem do motor, pistas, não achados)')
    const dossie = '# Capítulo\n\nIdioma do livro: pt-BR\n\n# VOZ\n\nv\n\n# CANON\n\nc'
    expect(pedidoAuditor(dossie, formal, [], [], { base })).toContain('# Registro (contagem do motor, pistas, não achados)')
    expect(pedidoAuditor(dossie, formal, [], [])).not.toContain('# Registro (contagem do motor')
  })
})
