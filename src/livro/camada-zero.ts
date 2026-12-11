// Separa o frontmatter YAML da Camada Zero (terceiro-tempo + calculo por cena) da prosa entregue pelo escritor.
// Sem frontmatter válido no topo, devolve o texto intacto.

export type ResultadoCamadaZero = {
  prosa: string
  camadaZero?: string
}

const ABERTURA_FRONTMATTER = /^(?:[ \t]*\n)*---[ \t]*\n([\s\S]*?)\n---[ \t]*(?:\n|$)/u
const ABERTURA_CERCA = /^(?:[ \t]*\n)*```([A-Za-z0-9_-]*)[ \t]*\n([\s\S]*?)\n```[ \t]*(?:\n|$)/u
const CHAVE_YAML = /^[A-Za-z0-9_-]+[ \t]*:/mu

function extrairBloco(normalizado: string): { corpoYaml: string; comprimento: number } | undefined {
  const direto = ABERTURA_FRONTMATTER.exec(normalizado)
  if (direto) return { corpoYaml: direto[1]!, comprimento: direto[0].length }

  const cerca = ABERTURA_CERCA.exec(normalizado)
  if (!cerca) return undefined
  const etiqueta = (cerca[1] ?? '').toLowerCase()
  const interno = cerca[2]!

  const frontmatterInterno = ABERTURA_FRONTMATTER.exec(interno)
  if (frontmatterInterno && !interno.slice(frontmatterInterno[0].length).trim()) {
    return { corpoYaml: frontmatterInterno[1]!, comprimento: cerca[0].length }
  }

  if (etiqueta === 'yaml' || etiqueta === 'yml') {
    return { corpoYaml: interno, comprimento: cerca[0].length }
  }
  return undefined
}

/**
 * Extrai o bloco de frontmatter YAML da linha 1 (direto entre `---` e `---`, ou cercado no topo em ` ```yaml ` / ` ``` `),
 * devolvendo `prosa` limpa (sem o frontmatter nem quebras em excesso no topo) e `camadaZero` pronta para gravar.
 */
export function separarCamadaZero(texto: string): ResultadoCamadaZero {
  const normalizado = texto.replace(/\r\n?/g, '\n')
  const achado = extrairBloco(normalizado)
  if (!achado) return { prosa: texto }
  const { corpoYaml, comprimento } = achado
  if (!CHAVE_YAML.test(corpoYaml)) return { prosa: texto }
  const camadaZero = `---\n${corpoYaml.trimEnd()}\n---\n`
  const prosa = normalizado.slice(comprimento).replace(/^\n+/u, '')
  return { prosa, camadaZero }
}
