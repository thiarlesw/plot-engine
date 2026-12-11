// Conferência mecânica do plano, antes de escrever. Não chama modelo.
//
// O que é grave (o capítulo não chega ao escritor):
// - o `livro.json` não existe, não é válido, ou não lista o capítulo;
// - a pasta do livro não é a raiz de um repositório git (o `promover` comita nele; sem repositório, o capítulo
//   escrito e pago só falharia no fim);
// - um arquivo que o livro declara não existe (`CANON.md`, `voiceRefs`, `plan`);
// - uma seção declarada em `plan` não existe no arquivo (é assim que o capítulo precisa estar no mapa, nos
//   cenários e no ledger: pela seção dele);
// - um `sceneId` declarado no capítulo não aparece no texto do plano do capítulo (`sceneIds` é opcional: o livro
//   sem marcador de cena não declara nenhum e nada se exige dele).
// O que é aviso (segue, em linguagem de autor): manuscrito do capítulo já existe (será sobrescrito ao aceitar);
// capítulo anterior sem manuscrito; capítulo anterior com manuscrito mas sem entrada em `continuidade.json`;
// referência por linhas que muda quando o arquivo muda; batidas declaradas que não existem; "[TODO" esquecido
// na voz ou no cânone; voz sem trecho de exemplo para o escritor ouvir o narrador; plano raso para o tamanho pedido.
//
// Não porta o conferidor de fichas e de tempo do Plot antigo: os livros não usam marcador de cena.
import { CapituloInexistente, ehRepositorioGit, existe, extrairLinhas, extrairSecao, lerContinuidade, lerDefinicao, lerLivro, lerTexto, recortarReferencia } from './livro'
import { lerBatidasDoLivro } from './batidas'
import { contarPalavras } from './revisao'

export type ConferenciaDoPlano = { bloqueios: string[]; avisos: string[] }

export type ConferenciaDoLivro = {
  bloqueios: string[]
  avisos: string[]
  capitulosProntos: string[]
  capitulosPendentes: string[]
}

function aparece(texto: string, id: string): boolean {
  const escapado = id.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  return new RegExp(`(?<![A-Za-z0-9])${escapado}(?![A-Za-z0-9])`).test(texto)
}

type ReferenciaDaConferencia = { path: string; section?: string; lines?: { start: number; end: number } }

/** Quantas linhas o arquivo tem (a última quebra no fim não conta linha vazia). */
function totalDeLinhas(texto: string): number {
  const total = texto.replace(/\r\n?/g, '\n').split('\n').length
  return texto.endsWith('\n') ? total - 1 : total
}

/** Aviso, em linguagem de autor, da referência por linhas: ela muda de lugar quando o arquivo muda. */
function avisoDeLinhas(ref: ReferenciaDaConferencia): string {
  return `A referência às linhas ${ref.lines!.start}–${ref.lines!.end} de ${ref.path} muda de lugar quando o arquivo muda: confira se ainda é o trecho de que o capítulo precisa.`
}

/**
 * Como detectar trecho de exemplo de prosa sem depender de título de seção de projeto nenhum:
 * exemplo é citação Markdown (linhas com `>`), convenção de Markdown e não do livro. Conta blocos
 * de citação separados por linha em branco ou prosa comum, com pelo menos 8 palavras de verdade
 * (marcadores `[TODO...]` tirados fora). Um bloco só não distingue exemplo de instrução citada,
 * e o conjunto mínimo que o autor ensina a preparar pede vários trechos — por isso o aviso dispara
 * abaixo de dois blocos com matéria.
 */
function blocosDeExemploDeProsa(texto: string): number {
  let blocos = 0
  let palavras = 0
  let dentro = false
  const fechar = () => {
    if (dentro && palavras >= 8) blocos++
    dentro = false
    palavras = 0
  }
  for (const linha of texto.split('\n')) {
    if (/^\s*>/.test(linha)) {
      dentro = true
      palavras += contarPalavras(linha.replace(/^\s*>\s?/u, '').replace(/\[TODO[^\]]*\]/gu, ' '))
    } else fechar()
  }
  fechar()
  return blocos
}

/**
 * O que o dossiê lê além do plano e da voz do capítulo (montarDossie): o planejamento global do livro (`planning`) e as
 * seções do plano do próximo capítulo. Arquivo ou seção que falta derruba o dossiê no meio da run; aqui vira bloqueio antes
 * da primeira chamada paga (achado 6 da auditoria contra o Bun, 06/12/2026; o Bun lia cada fonte da reserva antes do despacho,
 * `verifyInputs`).
 */
export async function conferirFontesDoDossie(
  livro: string,
  planejamento: ReadonlyArray<ReferenciaDaConferencia>,
  proximo: { id: string; plan: ReadonlyArray<ReferenciaDaConferencia> } | undefined,
  prefixo = '',
): Promise<string[]> {
  const bloqueios: string[] = []
  const conferir = async (ref: ReferenciaDaConferencia, origem: string) => {
    if (!(await existe(livro, ref.path))) {
      bloqueios.push(`${prefixo}arquivo declarado não existe (${origem}): ${ref.path}`)
      return
    }
    if (!ref.section && !ref.lines) return
    const conteudo = await lerTexto(livro, ref.path)
    if (ref.lines) {
      const total = totalDeLinhas(conteudo)
      if (ref.lines.start > total) bloqueios.push(`${prefixo}a referência às linhas ${ref.lines.start}–${ref.lines.end} não cabe em ${ref.path} (${origem}): o arquivo tem ${total} linhas.`)
      return
    }
    try {
      extrairSecao(conteudo, ref.section!)
    } catch {
      bloqueios.push(`${prefixo}a seção "${ref.section}" não existe em ${ref.path} (${origem})`)
    }
  }
  for (const ref of planejamento) await conferir(ref, 'planejamento do livro')
  for (const ref of proximo?.plan.filter((r) => r.section || r.lines) ?? []) await conferir(ref, `plano do próximo capítulo, ${proximo!.id}`)
  return bloqueios
}

export async function conferirPlano(livro: string, capitulo: string): Promise<ConferenciaDoPlano> {
  const bloqueios: string[] = []
  const avisos: string[] = []

  let definicao: Awaited<ReturnType<typeof lerDefinicao>>
  try {
    definicao = await lerDefinicao(livro, capitulo)
  } catch (erro) {
    const e = erro as NodeJS.ErrnoException
    if (e.code === 'ENOENT' || e.code === 'ENOTDIR') bloqueios.push(`O livro "${livro}" não tem livro.json.`)
    else if (erro instanceof CapituloInexistente) bloqueios.push(`O capítulo ${capitulo} não está no livro.json de "${livro}".`)
    else if (erro instanceof SyntaxError || e.name === 'ZodError') bloqueios.push(`O livro.json de "${livro}" não é válido: ${e.message}`)
    else throw erro
    return { bloqueios, avisos }
  }
  const { capitulo: cap, anterior, proximo, planejamento } = definicao

  if (!(await ehRepositorioGit(livro))) {
    bloqueios.push(`A pasta do livro "${livro}" não é um repositório git: rode "git init" nela (e faça o primeiro commit) antes de escrever.`)
  }

  const textoDoPlano: string[] = []
  let planoLegivel = true // sem o plano inteiro, a checagem das cenas só repetiria o problema já apontado
  // Textos resolvidos para os avisos de preparo (exemplo de prosa, "[TODO", plano raso): a voz e os exemplos
  // da voz, o cânone, e quanto do plano é recorte do capítulo (seção/linhas) contra o plano inteiro.
  const textosDaVoz: Array<{ caminho: string; texto: string }> = []
  let textoDoCanon: { caminho: string; texto: string } | undefined
  let palavrasPlanosEspecificos = 0
  let palavrasPlanoTotal = 0
  let temPlanoEspecifico = false
  const referencias = [
    { origem: 'cânone', path: 'CANON.md', section: undefined as string | undefined },
    ...cap.voiceRefs.map((r) => ({ origem: 'voz', ...r })),
    ...cap.reviewRefs.map((r) => ({ origem: 'revisão', ...r })),
    ...cap.styleSamples.map((r) => ({ origem: 'exemplos da voz', ...r })),
    ...cap.plan.map((r) => ({ origem: 'plano', ...r })),
  ]
  for (const ref of referencias) {
    if (!(await existe(livro, ref.path))) {
      bloqueios.push(`Arquivo declarado não existe (${ref.origem}): ${ref.path}`)
      if (ref.origem === 'plano') planoLegivel = false
      continue
    }
    if (ref.lines) avisos.push(avisoDeLinhas(ref))
    const registrar = (resolvido: string) => {
      if (ref.origem === 'voz' || ref.origem === 'exemplos da voz') textosDaVoz.push({ caminho: ref.path, texto: resolvido })
      if (ref.origem === 'cânone') textoDoCanon = { caminho: ref.path, texto: resolvido }
      if (ref.origem === 'plano') {
        textoDoPlano.push(resolvido)
        palavrasPlanoTotal += contarPalavras(resolvido)
        if (ref.section || ref.lines) {
          temPlanoEspecifico = true
          palavrasPlanosEspecificos += contarPalavras(resolvido)
        }
      }
    }
    if (!ref.section && !ref.lines) {
      registrar(await lerTexto(livro, ref.path))
      continue
    }
    const conteudo = await lerTexto(livro, ref.path)
    if (ref.lines) {
      const total = totalDeLinhas(conteudo)
      if (ref.lines.start > total) {
        bloqueios.push(`A referência às linhas ${ref.lines.start}–${ref.lines.end} não cabe em ${ref.path}: o arquivo tem ${total} linhas.`)
        if (ref.origem === 'plano') planoLegivel = false
        continue
      }
      registrar(extrairLinhas(conteudo, ref.lines))
      continue
    }
    try {
      registrar(extrairSecao(conteudo, ref.section!))
    } catch {
      bloqueios.push(`O capítulo ${capitulo} não tem a seção "${ref.section}" em ${ref.path}`)
      if (ref.origem === 'plano') planoLegivel = false
    }
  }

  const plano = textoDoPlano.join('\n\n')
  for (const cena of planoLegivel ? cap.sceneIds : []) {
    if (!aparece(plano, cena)) bloqueios.push(`A cena ${cena} do capítulo ${capitulo} não aparece no plano do capítulo.`)
  }
  bloqueios.push(...(await conferirFontesDoDossie(livro, planejamento, proximo, 'Dossiê: ')))

  if (cap.beatsPath && !(await existe(livro, cap.beatsPath))) {
    avisos.push(`As batidas declaradas deste capítulo não existem (${cap.beatsPath}): o dossiê segue sem elas.`)
  }
  // Preparo para escrever bem (avisos em linguagem de autor, nenhum bloqueia):
  // "[TODO" esquecido na voz ou no cânone.
  for (const { caminho, texto } of [...textosDaVoz, ...(textoDoCanon ? [textoDoCanon] : [])]) {
    // Com ou sem colchete ("[TODO ...]", "TODO do autor"): lembrete em maiúscula como palavra inteira.
    if (/\bTODO\b/u.test(texto)) avisos.push(`Ficou "TODO" em ${caminho}: troque o lembrete pela decisão antes de escrever o capítulo.`)
  }
  // Voz sem trecho de exemplo de prosa (detecção por citação, ver blocosDeExemploDeProsa).
  const exemplos = textosDaVoz.reduce((n, t) => n + blocosDeExemploDeProsa(t.texto), 0)
  if (exemplos < 2) {
    avisos.push('A voz deste capítulo não traz trechos de exemplo da prosa do narrador para o escritor ouvir como ele conta: junte dois ou mais trechos entre citações (linhas com >) na voz ou nos exemplos da voz.')
  }
  // Plano raso para o tamanho pedido: critério simples sobre a matéria que é do capítulo — as seções ou
  // linhas declaradas para ele no plano, mais as batidas dele. Sem nenhum recorte declarado, vale o plano
  // inteiro. Abaixo da metade do mínimo da faixa, o plano não dá conta do capítulo e ele sai em resumo.
  if (planoLegivel && cap.wordRange.min > 0) {
    const batidas = await lerBatidasDoLivro(livro, cap.id, cap.beatsPath)
    const palavrasBatidas = batidas ? contarPalavras(batidas.markdown) : 0
    const palavrasDoPlano = (temPlanoEspecifico ? palavrasPlanosEspecificos : palavrasPlanoTotal) + palavrasBatidas
    if (palavrasDoPlano * 2 < cap.wordRange.min) {
      avisos.push(`O plano deste capítulo tem pouca matéria para as ${cap.wordRange.min} palavras pedidas (${palavrasDoPlano} palavras no plano dele, contando as batidas): desenvolva o plano ou as batidas antes de escrever, senão o capítulo sai contando em resumo o que devia mostrar.`)
    }
  }
  if (await existe(livro, cap.outputPath)) avisos.push(`Já existe ${cap.outputPath}: será sobrescrito se o autor aceitar este capítulo.`)
  if (anterior) {
    if (!(await existe(livro, anterior.outputPath))) {
      avisos.push(`O capítulo anterior (${anterior.id}) não tem manuscrito aceito em ${anterior.outputPath}: o dossiê não traz o final dele.`)
    } else if (!(await lerContinuidade(livro)).some((c) => c.chapterId === anterior.id)) {
      avisos.push(`O capítulo anterior (${anterior.id}) tem manuscrito, mas não tem entrada em continuidade.json: o dossiê não traz a continuidade dele.`)
    }
  }
  return { bloqueios, avisos }
}

/**
 * Conferência mecânica do livro inteiro antes de iniciar a produção autônoma. Não chama modelo.
 * Valida `livro.json` (inclusive `atos`), repositório git, `CANON.md` e todas as
 * referências de voz, plano, seções e `sceneIds` de cada capítulo pendente (sem manuscrito em `outputPath`),
 * evitando descobrir um erro estrutural no capítulo 25 depois de já ter gasto cota nos anteriores.
 */
export async function conferirLivro(livro: string): Promise<ConferenciaDoLivro> {
  const bloqueios: string[] = []
  const avisos: string[] = []
  const capitulosProntos: string[] = []
  const capitulosPendentes: string[] = []

  let definicao: Awaited<ReturnType<typeof lerLivro>>
  try {
    definicao = await lerLivro(livro)
  } catch (erro) {
    const e = erro as NodeJS.ErrnoException
    if (e.code === 'ENOENT' || e.code === 'ENOTDIR') bloqueios.push(`O livro "${livro}" não tem livro.json.`)
    else if (erro instanceof SyntaxError || e.name === 'ZodError') bloqueios.push(`O livro.json de "${livro}" não é válido: ${e.message}`)
    else throw erro
    return { bloqueios, avisos, capitulosProntos, capitulosPendentes }
  }

  if (!(await ehRepositorioGit(livro))) {
    bloqueios.push(`A pasta do livro "${livro}" não é um repositório git: rode "git init" nela (e faça o primeiro commit) antes de escrever.`)
  }

  const temCanon = await existe(livro, 'CANON.md')
  if (!temCanon) bloqueios.push('Arquivo declarado não existe (cânone): CANON.md')

  const continuidade = await lerContinuidade(livro)
  const idsContinuidade = new Set(continuidade.map((c) => c.chapterId))
  const textosCache = new Map<string, string | null>()
  const lerComCache = async (caminho: string): Promise<string | null> => {
    if (textosCache.has(caminho)) return textosCache.get(caminho)!
    const ok = await existe(livro, caminho)
    const conteudo = ok ? await lerTexto(livro, caminho) : null
    textosCache.set(caminho, conteudo)
    return conteudo
  }

  bloqueios.push(...(await conferirFontesDoDossie(livro, definicao.planejamento, undefined, 'Livro: ')))
  for (const [indice, cap] of definicao.capitulos.entries()) {
    if (await existe(livro, cap.outputPath)) {
      capitulosProntos.push(cap.id)
      if (!idsContinuidade.has(cap.id)) {
        avisos.push(`Capítulo ${cap.id} já tem manuscrito em ${cap.outputPath}, mas não tem entrada em continuidade.json.`)
      }
      continue
    }
    capitulosPendentes.push(cap.id)

    const textoDoPlano: string[] = []
    let planoLegivel = true
    const referencias = [
      ...cap.voiceRefs.map((r) => ({ origem: 'voz', ...r })),
      ...cap.plan.map((r) => ({ origem: 'plano', ...r })),
    ]
    for (const ref of referencias) {
      const conteudo = await lerComCache(ref.path)
      if (conteudo === null) {
        bloqueios.push(`Capítulo ${cap.id}: arquivo declarado não existe (${ref.origem}): ${ref.path}`)
        if (ref.origem === 'plano') planoLegivel = false
        continue
      }
      if (ref.lines) {
        const total = totalDeLinhas(conteudo)
        if (ref.lines.start > total) {
          bloqueios.push(`Capítulo ${cap.id}: a referência às linhas ${ref.lines.start}–${ref.lines.end} não cabe em ${ref.path}: o arquivo tem ${total} linhas.`)
          if (ref.origem === 'plano') planoLegivel = false
        } else if (ref.origem === 'plano') textoDoPlano.push(extrairLinhas(conteudo, ref.lines))
        continue
      }
      if (!ref.section) {
        if (ref.origem === 'plano') textoDoPlano.push(conteudo)
        continue
      }
      try {
        const secao = recortarReferencia(conteudo, ref)
        if (ref.origem === 'plano') textoDoPlano.push(secao)
      } catch {
        bloqueios.push(`Capítulo ${cap.id}: seção "${ref.section}" não existe em ${ref.path}`)
        if (ref.origem === 'plano') planoLegivel = false
      }
    }

    const plano = textoDoPlano.join('\n\n')
    for (const cena of planoLegivel ? cap.sceneIds : []) {
      if (!aparece(plano, cena)) bloqueios.push(`Capítulo ${cap.id}: a cena ${cena} não aparece no plano do capítulo.`)
    }
    // O dossiê deste capítulo lê as seções do plano do próximo. Se o próximo ainda vai ser escrito, a volta dele confere o
    // mesmo plano; se já está escrito, foi pulado acima e só esta conferência o alcança.
    const proximo = definicao.capitulos[indice + 1]
    if (proximo && (await existe(livro, proximo.outputPath))) {
      bloqueios.push(...(await conferirFontesDoDossie(livro, [], proximo, `Capítulo ${cap.id}: `)))
    }
  }

  if (!capitulosPendentes.length) {
    avisos.push(`Todos os ${capitulosProntos.length} capítulos do livro "${livro}" já têm manuscrito em outputPath.`)
  }

  return { bloqueios, avisos, capitulosProntos, capitulosPendentes }
}
