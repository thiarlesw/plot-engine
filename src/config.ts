// Configuração do motor lida do ambiente do processo, no momento do uso, para o serviço (unidade systemd,
// `Environment=`) e os testes poderem trocar os valores sem cache em módulo.
import { resolve } from 'node:path'
import { validarPastaDeDadosDeProva } from './inngest/guarda-dados'

/** Pasta que contém um repositório git por livro. Obrigatória: não há caminho padrão no código. */
export function pastaDosLivros(): string {
  const valor = process.env.PLOT_LIVROS_DIR
  if (!valor) throw new Error('PLOT_LIVROS_DIR não definida: informe a pasta que contém os livros')
  return resolve(valor)
}

/**
 * Pasta de dados do motor, fora do git do livro (`plot-motor.db`). Caminho absoluto obrigatório.
 * Não há fallback para nenhum diretório padrão: quem sobe serviço e testes informa explicitamente.
 */
export function pastaDeDados(): string {
  return validarPastaDeDadosDeProva()
}
