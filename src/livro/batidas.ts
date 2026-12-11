import { access, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { pastaDoLivro } from './livro'

/**
 * Batidas do capítulo, lidas na íntegra. Com caminho declarado no `livro.json` (`beatsPath` do capítulo),
 * só esse caminho vale — declarado e ausente devolve `undefined` (o `conferirPlano` avisa). Sem declaração
 * vale o padrão `planejamento/batidas/<CAP>.md` (e a variante minúscula), como sempre foi.
 */
export async function lerBatidasDoLivro(
  livroId: string,
  capituloId: string,
  declarado?: string,
): Promise<{ caminho: string; markdown: string } | undefined> {
  const pasta = pastaDoLivro(livroId)
  const caminhoDeclarado = declarado?.replaceAll('\\', '/').trim()
  const relativos = caminhoDeclarado
    ? [caminhoDeclarado]
    : [join('planejamento', 'batidas', `${capituloId}.md`), join('planejamento', 'batidas', `${capituloId.toLowerCase()}.md`)]
  for (const caminho of relativos) {
    const absoluto = join(pasta, caminho)
    if (!(await access(absoluto).then(() => true, () => false))) continue
    const raw = await readFile(absoluto, 'utf-8')
    if (raw.trim()) return { caminho: caminho.replaceAll('\\', '/'), markdown: raw.trim() }
  }
  return undefined
}
