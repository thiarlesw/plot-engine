// Registro das funções reais do motor no Inngest.
import { criarFuncaoCapitulo, eventoCancelarCapitulo, eventoExecutarCapitulo } from './capitulo'
import { criarClienteInngest } from './cliente'
import { eventoAvancarLivro, eventoCancelarLivro } from './eventos-livro'
import { criarFuncaoLivro } from './livro'
import {
  criarFuncaoRevisaoDeAto,
  eventoCancelarRevisaoDeAto,
  eventoExecutarRevisaoDeAto,
} from './revisao-de-ato'

export const inngest = criarClienteInngest()

export const capituloFuncao = criarFuncaoCapitulo(inngest)
export const revisaoDeAtoFuncao = criarFuncaoRevisaoDeAto(inngest)
export const livroFuncao = criarFuncaoLivro(inngest, {
  capitulo: capituloFuncao,
  revisaoDeAto: revisaoDeAtoFuncao,
})

export const eventos = {
  executarCapitulo: eventoExecutarCapitulo,
  cancelarCapitulo: eventoCancelarCapitulo,
  executarRevisaoDeAto: eventoExecutarRevisaoDeAto,
  cancelarRevisaoDeAto: eventoCancelarRevisaoDeAto,
  avancarLivro: eventoAvancarLivro,
  cancelarLivro: eventoCancelarLivro,
}

export const EVENTOS = {
  executarCapitulo: eventos.executarCapitulo.name,
  cancelarCapitulo: eventos.cancelarCapitulo.name,
  executarRevisaoDeAto: eventos.executarRevisaoDeAto.name,
  cancelarRevisaoDeAto: eventos.cancelarRevisaoDeAto.name,
  avancarLivro: eventos.avancarLivro.name,
  cancelarLivro: eventos.cancelarLivro.name,
} as const

export const funcoes = [capituloFuncao, revisaoDeAtoFuncao, livroFuncao] as const
