import { chmod, mkdir, readFile, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'

export type Comportamento = { texto?: string; json?: unknown; tipo?: 'cota' | 'conta' | 'erro'; esperaMs?: number; atrasoSigtermMs?: number; usage?: Record<string, number>; custo?: number; edicoes?: Array<{ antes: string; depois: string }>; mensagem?: string }
export type Roteiro = Record<string, Comportamento[]>
export type Chamada = { evento: 'inicio'; cli: string; papel: string; indice: number; args: string[]; usuario: string; cwd?: string; pid: number }

const cliFalsa = resolve(__dirname, '../fake-cli/cli.mjs')

/** Cria a pasta `bin` com um script por CLI, o roteiro e o registro. Devolve o que o teste precisa. */
export async function instalarClisFalsas(pasta: string, roteiro: Roteiro) {
  const bin = join(pasta, 'bin')
  await mkdir(bin, { recursive: true })
  for (const cli of ['claude', 'agy']) {
    const script = join(bin, cli)
    await writeFile(script, `#!/bin/sh\nFAKE_DIR='${pasta}' exec node '${cliFalsa}' ${cli} "$@"\n`)
    await chmod(script, 0o755)
  }
  await writeFile(join(pasta, 'roteiro.json'), JSON.stringify(roteiro))
  await writeFile(join(pasta, 'chamadas.jsonl'), '')
  return {
    bin,
    async chamadas(): Promise<Chamada[]> {
      const texto = await readFile(join(pasta, 'chamadas.jsonl'), 'utf-8')
      return texto.split('\n').filter(Boolean).map((l) => JSON.parse(l)).filter((c) => c.evento === 'inicio')
    },
  }
}

export function contar(chamadas: Chamada[], cli: string, papel: string): number {
  return chamadas.filter((c) => c.cli === cli && c.papel === papel).length
}
