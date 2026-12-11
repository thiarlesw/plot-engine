import { describe, expect, it } from 'vitest'
import { conferirEcos, secaoEcosDeclarados, separarEcos } from '../src/livro/ecos-declarados'
import { pedidoAuditor } from '../src/livro/pedidos'

const aceitos = [{ capitulo: 'P01', ordem: 1, texto: 'Remi conferiu o guindaste e a lanterna do cais.\n\nA porta se fechou.' }]

describe('ecos declarados pelo escritor (porte de ecos.js do Bun)', () => {
  it('tira o bloco da prosa e lê a lista', () => {
    const resposta = 'Prosa do capítulo.\n\n<!-- ecos [{"capitulo":"P01","trecho":"conferiu o guindaste e a lanterna","uso":"eco"}] -->\n'
    const { prosa, ecos } = separarEcos(resposta)
    expect(prosa).toBe('Prosa do capítulo.\n')
    expect(ecos).toEqual({ declarados: [{ capitulo: 'P01', trecho: 'conferiu o guindaste e a lanterna', uso: 'eco' }], problemas: [] })
  })

  it('sem bloco o texto fica intacto; bloco ilegível sai da prosa e vira problema', () => {
    expect(separarEcos('Só prosa.')).toEqual({ prosa: 'Só prosa.' })
    const { prosa, ecos } = separarEcos('Prosa.\n<!-- ecos [nao é json] -->')
    expect(prosa).toBe('Prosa.')
    expect(ecos?.problemas[0]).toMatch(/não é JSON/)
  })

  it('confere capítulo aceito, trecho literal com 20 caracteres e repetição', () => {
    expect(conferirEcos([{ capitulo: 'cap-01', trecho: 'conferiu o   guindaste\ne a lanterna', uso: 'eco' }], aceitos)).toEqual([])
    const problemas = conferirEcos(
      [
        { capitulo: 'P01', trecho: 'curto demais', uso: 'eco' },
        { capitulo: 'P09', trecho: 'conferiu o guindaste e a lanterna', uso: 'eco' },
        { capitulo: 'P01', trecho: 'trecho inventado que não existe', uso: 'evitar' },
        { capitulo: 'P01', trecho: 'conferiu o guindaste e a lanterna', uso: 'eco' },
        { capitulo: 'P01', trecho: 'conferiu o guindaste e a lanterna', uso: 'eco' },
      ],
      aceitos,
    )
    expect(problemas).toHaveLength(4)
    expect(problemas.join('\n')).toMatch(/menos de 20/)
    expect(problemas.join('\n')).toMatch(/P09 não é capítulo aceito/)
    expect(problemas.join('\n')).toMatch(/não está literalmente/)
    expect(problemas.join('\n')).toMatch(/repete o trecho/)
  })

  it('a conferência vai ao auditor como pista', () => {
    expect(secaoEcosDeclarados(undefined)).toBe('')
    const pedido = pedidoAuditor('dossiê', 'Texto.', undefined, [], {
      ecos: { declarados: [{ capitulo: 'P01', trecho: 'trecho inventado que não existe', uso: 'eco' }], problemas: ['ecos[0].trecho não está literalmente no capítulo aceito P01'] },
    })
    expect(pedido).toContain('# Ecos declarados pelo escritor (pistas, não achados)')
    expect(pedido).toContain('O motor não confirmou')
  })
})
