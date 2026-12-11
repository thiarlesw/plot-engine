import { describe, expect, it } from 'vitest'
import { conferirBaseFormal, configBaseFormalDoDossie, linhaConfigBaseFormal, secaoBaseFormal } from '../src/livro/base-formal'
import { pedidoAuditor } from '../src/livro/pedidos'

describe('base formal da prosa (porte do validateProseCraft do Bun)', () => {
  it('acusa ponto e vírgula, dois-pontos e travessão de inciso na narração', () => {
    const texto = [
      'Ele chegou cedo; ninguém viu.',
      'Disse uma coisa: nada.',
      'O cais — vazio — esperava.',
      'Às 9:23 o navio apitou.',
      '> Assunto: Proposta',
      '— Tá tudo certo? — eu disse. — Tá.',
    ].join('\n\n')
    const regras = conferirBaseFormal(texto).map((o) => `${o.linha}:${o.regra}`)
    expect(regras).toEqual(['1:ponto_e_virgula', '3:dois_pontos', '5:travessao_narrativo'])
  })

  it('texto limpo não gera seção no pedido do auditor', () => {
    expect(secaoBaseFormal(conferirBaseFormal('Remi abriu a porta.\n\n— Bom dia — ele disse.'))).toBe('')
    expect(pedidoAuditor('dossiê', 'Remi abriu a porta.', undefined)).not.toContain('Conferência mecânica')
  })

  it('violação entra no pedido do auditor como required', () => {
    const pedido = pedidoAuditor('dossiê', 'Remi abriu a porta; saiu.', undefined)
    expect(pedido).toContain('# Conferência mecânica da base formal (motor)')
    expect(pedido).toContain('Linha 1 (ponto e vírgula')
  })

  it('na reauditoria (com base) só confere as linhas alteradas, como o Bun (politica.js:3944-4011)', () => {
    const base = 'Ele chegou cedo; ninguém viu.\n\nRemi abriu a porta.'
    const novo = 'Ele chegou cedo; ninguém viu.\n\nRemi abriu a porta; saiu.'
    expect(conferirBaseFormal(novo).map((o) => o.linha)).toEqual([1, 3])
    expect(conferirBaseFormal(novo, 'pt-BR', base).map((o) => o.linha)).toEqual([3])
    expect(pedidoAuditor('dossiê', novo, [], [], { base })).toContain('Linha 3 (ponto e vírgula')
    expect(pedidoAuditor('dossiê', novo, [], [], { base })).not.toContain('Linha 1 (ponto e vírgula')
  })
})
describe('base formal configurável pelo livro (livro.json baseFormal)', () => {
  const texto = 'Ele chegou cedo; ninguém viu.\n\nO cais — vazio — esperava.'

  it('sem configuração vale o comportamento de sempre: os dois proibidos', () => {
    expect(conferirBaseFormal(texto).map((o) => o.regra)).toEqual(['ponto_e_virgula', 'travessao_narrativo'])
    expect(configBaseFormalDoDossie('# Capítulo\n\nIdioma do livro: pt-BR')).toEqual({ pontoEVirgula: true, travessaoInciso: true })
  })

  it('permitir ponto e vírgula tira só essa proibição', () => {
    const r = conferirBaseFormal(texto, 'pt-BR', undefined, { pontoEVirgula: false, travessaoInciso: true })
    expect(r.map((o) => o.regra)).toEqual(['travessao_narrativo'])
  })

  it('permitir travessão de inciso tira só essa proibição', () => {
    const r = conferirBaseFormal(texto, 'pt-BR', undefined, { pontoEVirgula: true, travessaoInciso: false })
    expect(r.map((o) => o.regra)).toEqual(['ponto_e_virgula'])
  })

  it('a linha do dossiê carrega a configuração declarada', () => {
    const dossie = `# Capítulo\n\n${linhaConfigBaseFormal({ pontoEVirgula: false, travessaoInciso: false })}`
    expect(configBaseFormalDoDossie(dossie)).toEqual({ pontoEVirgula: false, travessaoInciso: false })
    expect(pedidoAuditor(dossie, texto, undefined)).not.toContain('Conferência mecânica da base formal')
  })
})
