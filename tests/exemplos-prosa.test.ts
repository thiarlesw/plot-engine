import { describe, expect, it } from 'vitest'
import { secaoExemplosProsa } from '../src/livro/exemplos-prosa'
import { dossieParaEscritor, pedidoAuditor, pedidoAuditorVoz, pedidoEscritorAgente, pedidoExpansaoAgente, pedidoIntimidade, pedidoReescritaAgente, pedidoRevisor } from '../src/livro/pedidos'

describe('exemplos de prosa por idioma (porte de prompts/prosa e plot/exemplos-prosa.js do Bun)', () => {
  const dossie = (idioma: string) => `# Capítulo\n\nIdioma do livro: ${idioma}\n`
  it('o núcleo do escritor (dossie.md) recebe fala e escrita; a intimidade recebe também intimidade', () => {
    // Passo 1: as amostras vão dentro do dossie.md (secaoExemplosProsa sobre o dossiê), não no prompt.
    const escrita = secaoExemplosProsa(dossie('pt-BR'), 'escrita')
    expect(escrita).toContain('# Exemplos de referência (pt-BR; não são fontes nem texto a copiar)')
    expect(escrita).toContain('— Você deixou aberto?')
    expect(escrita).not.toContain('Membro viril')
    expect(pedidoIntimidade(dossie('en-US'), 'x', 2)).toContain('“Slower”')
    expect(pedidoEscritorAgente('/pasta')).toContain('/pasta/dossie.md')
  })
  it('suprime os exemplos genéricos no núcleo quando há # VOZ no dossiê (com ou sem amostra própria)', () => {
    const comVoz = '# Capítulo\n\nIdioma do livro: pt-BR\n\n# VOZ\n\nvoz própria do narrador'
    const comAmostra = `${comVoz}\n\n# Exemplos de referência da voz\n\nAMOSTRA-PROPRIA`
    for (const d of [comVoz, comAmostra]) {
      for (const pedido of [
        pedidoEscritorAgente('/pasta'),
        pedidoReescritaAgente('/pasta', 'diag'),
        pedidoExpansaoAgente('/pasta', { min: 100, max: 200 }, 'texto aprovado'),
        pedidoRevisor({ dossie: d, candidato: 'Texto.', achados: [], ids: [], minimoDaFaixa: 1, tentativa: 1, descartes: [] }),
      ]) {
        expect(pedido).not.toContain('Lia tirou a chave')
        expect(pedido).not.toContain('Subtexto sem rótulo')
        expect(pedido).not.toContain('# Exemplos de referência (pt-BR')
      }
      expect(secaoExemplosProsa(d, 'escrita')).not.toContain('Lia tirou a chave')
      expect(pedidoAuditorVoz(d, 'Texto.', undefined)).toContain('Lia tirou a chave')
    }
    // A amostra própria continua no núcleo preservado por dossieParaEscritor (vai para o dossie.md).
    expect(dossieParaEscritor(comAmostra)).toContain('AMOSTRA-PROPRIA')
  })
  it('mantém exemplos genéricos no núcleo quando # VOZ está vazio (livro sem VOZ)', () => {
    const dossieVozVazia = '# Capítulo\n\nIdioma do livro: pt-BR\n\n# VOZ\n\n\n\n# CANON\n\nMundo.'
    expect(secaoExemplosProsa(dossieVozVazia, 'escrita')).toContain('Lia tirou a chave')
    expect(pedidoRevisor({ dossie: dossieVozVazia, candidato: 'Texto.', achados: [], ids: [], minimoDaFaixa: 1, tentativa: 1, descartes: [] })).toContain('Subtexto sem rótulo')
  })
  it('idioma sem exemplos no Bun não recebe seção', () => {
    expect(secaoExemplosProsa(dossie('es-ES'), 'escrita')).toBe('')
  })
})

// Achado 8 da auditoria contra o Bun (06/12/2026): a seção "leitura" ia ao auditor e os exemplos de escrita ao revisor
describe('exemplos no auditor e no revisor (Bun, exemplos-prosa.js:5-13)', () => {
  const dossieComVoz = '# Capítulo\n\nID: P02\nIdioma do livro: pt-BR\n\n# VOZ\n\nv'
  const dossieSemVoz = '# Capítulo\n\nID: P02\nIdioma do livro: pt-BR\n'
  it('o auditor recebe fala e leitura', () => {
    const p = pedidoAuditor(dossieComVoz, 'Texto.', undefined)
    expect(p).toContain('Calque possível: “Ele tomou lugar ao lado dela.”')
    expect(p).toContain('— Você deixou aberto?')
    expect(p).not.toContain('Subtexto sem rótulo')
  })
  it('o revisor recebe fala e escrita só quando o livro não tem # VOZ', () => {
    const pSemVoz = pedidoRevisor({ dossie: dossieSemVoz, candidato: 'Texto.', achados: [], ids: [], minimoDaFaixa: 1, tentativa: 1, descartes: [] })
    expect(pSemVoz).toContain('Subtexto sem rótulo')
    expect(pSemVoz).not.toContain('Calque possível')

    const pComVoz = pedidoRevisor({ dossie: dossieComVoz, candidato: 'Texto.', achados: [], ids: [], minimoDaFaixa: 1, tentativa: 1, descartes: [] })
    expect(pComVoz).not.toContain('Subtexto sem rótulo')
    expect(pComVoz).not.toContain('Lia tirou a chave')
  })
  it('o escritor-agente não recebe faixa de palavras; a expansão recebe a contagem do motor e o mínimo', () => {
    expect(pedidoEscritorAgente('/pasta')).not.toMatch(/\d+ palavras/)
    const exp = pedidoExpansaoAgente('/pasta', { min: 3000, max: 3400 }, 'um dois três')
    expect(exp).toContain('tem 3 palavras pela contagem do motor, abaixo do mínimo de 3000')
  })
})
