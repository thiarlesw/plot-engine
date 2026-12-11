// Nota do autor já coberta. Caso de ensaio: a decisão `nova-rodada` com a nota "Resolver só
// o X-10..." tinha voltado para o autor depois do `pass`, com a pendência AUTOR "bloqueio do revisor: a nota pede só a correção do
// X-10, já coberta pelas edições acima". A nota coberta pelas edições não pode virar pendência.
import { describe, expect, it } from 'vitest'
import { idsCobertosPelaRevisao, revisaoSchema } from '../src/livro/revisao'
import { pedidoRevisor } from '../src/livro/pedidos'
import { instrucoesRevisor } from '../src/papeis/revisor'

const revisaoDeEnsaio = {
  edicoes: [{ findingId: 'X-10', antes: 'Ele guardou a chave do armário', depois: 'O Mendes guardou a chave do armário' }],
  blockers: [],
  notaCoberta: true,
}

describe('nota do autor coberta pela revisão', () => {
  it('o revisor declara a nota coberta num campo próprio, e o motor a dá por resolvida', () => {
    const revisao = revisaoSchema.parse(revisaoDeEnsaio)
    expect(idsCobertosPelaRevisao(revisao, 'Resolver só o X-10')).toEqual(['AUTOR'])
  })

  it('sem nota, ou sem a declaração, nada fica coberto', () => {
    const revisao = revisaoSchema.parse(revisaoDeEnsaio)
    expect(idsCobertosPelaRevisao(revisao, undefined)).toEqual([])
    expect(idsCobertosPelaRevisao(revisaoSchema.parse({ edicoes: [], blockers: ['AUTOR: violaria a VOZ'] }), 'nota')).toEqual([])
  })

  it('o revisor e o pedido dizem como declarar a nota coberta em vez de bloquear', () => {
    expect(instrucoesRevisor).toContain('"notaCoberta": true')
    const pedido = pedidoRevisor({ dossie: '', candidato: 'texto', achados: [], ids: ['X-10', 'AUTOR'], minimoDaFaixa: 1, nota: 'Resolver só o X-10', tentativa: 1, descartes: [] })
    expect(pedido).toContain('notaCoberta')
  })
})
