import { readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

/** Reinicia o roteiro, as sessões e o registro da CLI falsa entre cenários, sem trocar o bin no PATH da app. */
export async function reiniciarFakes(pasta: string, roteiro: Record<string, unknown[]>): Promise<void> {
  await writeFile(join(pasta, 'roteiro.json'), JSON.stringify(roteiro))
  await writeFile(join(pasta, 'chamadas.jsonl'), '')
  await rm(join(pasta, 'sessoes.json'), { force: true })
}

export type ChamadaFake = {
  evento: string
  cli: string
  papel: string
  indice: number
  args: string[]
  sessionId?: string
  resumeSessionId?: string
  forkSession?: boolean
  temSystemPrompt?: boolean
  usuario: string
  cwd?: string
  pid: number
  envKeys?: string[]
}

export async function lerChamadas(pasta: string): Promise<ChamadaFake[]> {
  const texto = await readFile(join(pasta, 'chamadas.jsonl'), 'utf-8')
  return texto
    .split('\n')
    .filter(Boolean)
    .map((l) => JSON.parse(l) as ChamadaFake)
    .filter((c) => c.evento === 'inicio')
    // As contagens destes testes são do Claude. O agy (segundo leitor de ato, 10/12/2026) sem roteiro falha e o ato segue;
    // as chamadas dele têm teste próprio em tests/segundo-leitor-de-ato.test.ts.
    .filter((c) => c.cli !== 'agy')
}

export function contar(chamadas: ChamadaFake[], papel: string): number {
  return chamadas.filter((c) => c.papel === papel).length
}

/**
 * Espera a app ligar ao Inngest pelo `connect` (WebSocket ao gateway 8289): o connect sincroniza sozinho, sem
 * `PUT /api/inngest`. A app informa o estado da conexão em `/plot/saude`.
 */
export async function esperarConexaoInngest(app: string, timeoutMs = 60_000): Promise<void> {
  const inicio = Date.now()
  let ultimo: unknown
  while (Date.now() - inicio < timeoutMs) {
    try {
      const r = await fetch(`${app}/plot/saude`)
      if (r.ok) {
        ultimo = ((await r.json()) as { conexaoInngest?: unknown }).conexaoInngest
        if (ultimo === 'ACTIVE') return
      }
    } catch {}
    await new Promise((r) => setTimeout(r, 200))
  }
  throw new Error(`a app não ligou ao Inngest pelo connect; último estado: ${JSON.stringify(ultimo)}`)
}

export async function marcarJanela(caminho: string, conteudo: string): Promise<void> {
  await writeFile(caminho, conteudo)
}