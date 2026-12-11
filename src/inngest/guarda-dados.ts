import { existsSync, lstatSync, readlinkSync, realpathSync } from 'node:fs'
import { basename, dirname, join, resolve, sep } from 'node:path'

function resolverComSymlinks(caminhoAbsoluto: string): string {
  let atual = caminhoAbsoluto
  const cauda: string[] = []
  for (let profundidade = 0; profundidade < 40; profundidade++) {
    if (existsSync(atual)) {
      return join(realpathSync(atual), ...cauda)
    }
    try {
      const st = lstatSync(atual)
      if (st.isSymbolicLink()) {
        atual = resolve(dirname(atual), readlinkSync(atual))
        continue
      }
    } catch {
      // Caminho ainda não existe nem como symlink quebrado: sobe para o ancestral.
    }
    const pai = dirname(atual)
    if (pai === atual) break
    cauda.unshift(basename(atual))
    atual = pai
  }
  return caminhoAbsoluto
}

/**
 * Recusa uma execução sem `PLOT_DADOS_DIR` e qualquer pasta de dados dentro
 * da pasta proibida declarada em `PLOT_PASTA_DE_DADOS_PROIBIDA` (opcional:
 * serve, por exemplo, para impedir que este motor use a pasta de dados de
 * outro motor instalado na mesma máquina). Resolve symlinks pelo caminho ou
 * ancestral existente antes da comparação. Roda antes de qualquer cliente
 * de banco ser criado.
 */
export function validarPastaDeDadosDeProva(env: NodeJS.ProcessEnv = process.env): string {
  const valor = env.PLOT_DADOS_DIR
  if (!valor) {
    throw new Error('PLOT_DADOS_DIR não definida: o motor exige uma pasta de dados explícita')
  }
  const pasta = resolve(valor)
  const proibidaValor = env.PLOT_PASTA_DE_DADOS_PROIBIDA
  if (proibidaValor) {
    const proibida = resolverComSymlinks(resolve(proibidaValor))
    const pastaReal = resolverComSymlinks(pasta)
    if (pastaReal === proibida || pastaReal.startsWith(`${proibida}${sep}`)) {
      throw new Error(`PLOT_DADOS_DIR não pode apontar para a pasta de dados proibida: ${pasta}`)
    }
  }
  return pasta
}
