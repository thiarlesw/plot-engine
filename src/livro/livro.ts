// Leitura e escrita dos arquivos do livro. Os arquivos são produto: o workflow lê deles o conteúdo
// (voz, cânone, plano) e grava neles rascunhos, pareceres e o manuscrito. Nada aqui decide o fluxo;
// o andamento do capítulo fica no banco do motor (`plot_runs`).
import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { lstat, mkdir, open, readdir, readFile, realpath, rename, rm, stat } from 'node:fs/promises'
import { dirname, isAbsolute, join, posix, relative, resolve } from 'node:path'
import { promisify } from 'node:util'
import { z } from 'zod'
import { clienteDoBanco } from '../banco'
import { pastaDosLivros } from '../config'
import { blocosDoPlano, cenasDoPlano, secaoDeEcos } from '../memoria/ecos'
import { acumularContinuidade, formatarContinuidadeCompacta, projetarContinuidade, type CapituloAceito, type DeltaDeContinuidade } from './continuidade'
import { conferirBaseFormal, linhaConfigBaseFormal, listaDeOcorrencias, type ConfigBaseFormal } from './base-formal'
import { lerBatidasDoLivro } from './batidas'
import { hooksDoEscritorAgente } from './hook-contagem'
import { lembretesDoCapitulo } from './lembretes'
import { secaoPaginas } from './paginas'
import { continuidadeSchema } from './parecer'
import { cartaAoEscritorDoParecer, juntarCartas, TITULO_CARTA_NO_DOSSIE } from './parecer-de-ato'

const executar = promisify(execFile)

const identificador = /^[A-Za-z0-9][A-Za-z0-9._-]*$/

/**
 * Referência a arquivo do livro, recortada por `section` (título Markdown) OU por `lines` (intervalo
 * 1-based inclusivo, `{ start, end }`, como nos manifestos antigos): os dois juntos seriam ambíguos, então
 * o schema recusa. `papel` é o papel que o próprio livro declara para a referência (ex.: `"ledger"`,
 * `"rules"`); o motor age só sobre os papéis que conhece, sem adivinhar pelo nome do arquivo.
 */
const referenciaSchema = z
  .object({
    path: z.string().min(1),
    section: z.string().min(1).optional(),
    lines: z.object({ start: z.number().int().min(1), end: z.number().int().min(1) }).optional(),
    papel: z.string().min(1).optional(),
  })
  .superRefine((r, ctx) => {
    if (r.section && r.lines) ctx.addIssue({ code: 'custom', message: 'a referência declara section e lines ao mesmo tempo: declare só um recorte.' })
    if (r.lines && r.lines.end < r.lines.start) ctx.addIssue({ code: 'custom', path: ['lines', 'end'], message: 'o fim das linhas é menor que o começo.' })
  })

const capituloSchema = z.object({
  id: z.string().regex(identificador),
  order: z.number().int(),
  title: z.string(),
  pov: z.string().optional(),
  wordRange: z.object({ min: z.number().int().min(0), max: z.number().int().min(1) }),
  intimate: z.boolean().optional().default(false),
  // Opcional: os livros reais não têm marcador de cena. Sem IDs, o plano do capítulo vale como um todo.
  sceneIds: z.array(z.string()).optional().default([]),
  plan: z.array(referenciaSchema),
  voiceRefs: z.array(referenciaSchema),
  reviewRefs: z.array(referenciaSchema).optional().default([]),
  styleSamples: z.array(referenciaSchema).optional().default([]),
  outputPath: z.string().min(1),
  // Batidas declaradas deste capítulo (caminho no livro). Sem declaração vale o padrão
  // `planejamento/batidas/<CAP>.md` (batidas.ts); declaradas, só esse caminho vale.
  beatsPath: z.string().min(1).optional(),
}).superRefine((c, ctx) => {
  const problema = problemaDoOutputPath(c.outputPath)
  if (problema) ctx.addIssue({ code: 'custom', path: ['outputPath'], message: `Capítulo ${c.id}: outputPath "${c.outputPath}" ${problema}` })
})

// Onde o `promover` grava o manuscrito. Um erro de digitação aqui apagaria um arquivo do livro, então o schema recusa o que
// o motor mesmo grava ou controla: o livro.json, o continuidade.json, o CANON.md, o git e as pastas de rascunhos e pareceres.
// A comparação ignora maiúsculas porque o livro pode estar num disco NTFS (case-insensitive).
const ARQUIVOS_RESERVADOS = ['livro.json', 'continuidade.json', 'canon.md', 'fatos-novos.md', 'relatorio-final.md', 'manuscrito/livro-completo.md']
const PASTAS_RESERVADAS = ['.git', 'rascunhos', 'pareceres']

/** Forma canônica para comparar caminhos: separadores `/`, sem `.` nem `..`, minúscula. */
function chaveDoCaminho(caminho: string): string {
  return posix.normalize(caminho.replaceAll('\\', '/')).toLowerCase()
}

function problemaDoOutputPath(caminho: string): string | undefined {
  const chave = chaveDoCaminho(caminho)
  if (isAbsolute(caminho) || chave.startsWith('../') || chave === '..') return 'sai da pasta do livro.'
  if (!chave.endsWith('.md')) return 'precisa terminar em .md.'
  const segmentos = chave.split('/')
  if (segmentos[0] === '.git') return 'fica dentro de .git.'
  if (ARQUIVOS_RESERVADOS.includes(chave)) return 'é um arquivo que o motor controla (livro.json, continuidade.json, CANON.md, fatos-novos.md, RELATORIO-FINAL.md ou manuscrito/LIVRO-COMPLETO.md).'
  if (segmentos.length > 1 && PASTAS_RESERVADAS.includes(segmentos[0]!)) return `fica dentro de ${segmentos[0]}/, pasta de trabalho do motor.`
  return undefined
}

// `executores` e outros campos do livro.json existem no arquivo, mas não são lidos: o modelo de cada
// papel é do código dos agents, não de um arquivo do livro.
const pessoaSchema = z.object({ id: z.string().min(1), nome: z.string().min(1), apelidos: z.array(z.string().min(1)).optional() })
// Ato: o último capítulo dele fecha o ato (os capítulos vão do seguinte ao ato anterior até `ultimoCapitulo`). O revisor de ato
// lê esse trecho. `livro` é a palavra reservada da revisão do livro inteiro, então não serve de id de ato.
const atoSchema = z.object({
  id: z.string().regex(identificador).refine((id) => id.toLowerCase() !== 'livro', { message: 'o id "livro" é reservado à revisão do livro inteiro' }),
  titulo: z.string().min(1).optional(),
  ultimoCapitulo: z.string().regex(identificador),
})
export type Ato = z.infer<typeof atoSchema>

const livroSchema = z
  .object({
    language: z.string(),
    chapters: z.array(capituloSchema).min(1),
    // Lembretes (opcionais): `pessoas` liga o aviso de personagem ausente; `lembretes` troca os limiares (padrão 4 e 5);
    // `lembretesIntencionais` é a decisão do autor de pausar um fio de propósito, e fica no livro, no git.
    pessoas: z.array(pessoaSchema).optional().default([]),
    lembretes: z.object({ fioParado: z.number().int().positive().optional(), ausente: z.number().int().positive().optional() }).optional(),
    lembretesIntencionais: z.array(z.object({ chave: z.string().min(1), motivo: z.string() })).optional().default([]),
    // Atos (opcionais): sem eles só existe a revisão do livro inteiro.
    atos: z.array(atoSchema).optional().default([]),
    // entra no dossiê de todo capítulo, depois do CANON. Referência que o plano do capítulo já traz não se repete.
    planning: z.array(referenciaSchema).optional().default([]),
    // todo capítulo, antes dos voiceRefs dele. Referência que o capítulo já traz não se repete. Achado 8 da auditoria
    // contra o Bun (06/12/2026): sem ela, a VOZ.md global só entrava se cada capítulo a listasse.
    voice: z.array(referenciaSchema).optional().default([]),
    // Base formal do livro (opcional): proibir ponto e vírgula e travessão de inciso é decisão do projeto.
    // Sem declaração os dois são proibidos, como o motor sempre fez.
    baseFormal: z.object({ pontoEVirgula: z.boolean().optional(), travessaoInciso: z.boolean().optional() }).optional().default({}),
    // Títulos de seções da VOZ que só servem à revisão (opcionais, na língua do projeto): o dossiê do
    // escritor as tira da voz; o do auditor de voz as mantém. Sem declaração, nada se tira.
    titulosDeVozSoParaRevisao: z.array(z.string().min(1)).optional().default([]),
    // Calibração por narrador (Passo 3 do PLANO-PROSA-VIVA): no modo autônomo, o primeiro capítulo de cada narrador espera o
    // aceite do autor antes de o encadeamento seguir. Padrão ligada; `false` desliga.
    calibracaoPorNarrador: z.boolean().optional().default(true),
  })
  .superRefine((livro, ctx) => {
  const ordemDe = new Map(livro.chapters.map((c) => [c.id, c.order]))
  const idsDeAto = new Set<string>()
  let ultimaOrdem = -Infinity
  for (const [i, ato] of livro.atos.entries()) {
    if (idsDeAto.has(ato.id.toLowerCase())) ctx.addIssue({ code: 'custom', path: ['atos', i, 'id'], message: `Ato ${ato.id}: o id se repete.` })
    idsDeAto.add(ato.id.toLowerCase())
    const ordem = ordemDe.get(ato.ultimoCapitulo)
    if (ordem === undefined) {
      ctx.addIssue({ code: 'custom', path: ['atos', i, 'ultimoCapitulo'], message: `Ato ${ato.id}: ultimoCapitulo "${ato.ultimoCapitulo}" não é um capítulo do livro.` })
      continue
    }
    if (ordem <= ultimaOrdem) ctx.addIssue({ code: 'custom', path: ['atos', i, 'ultimoCapitulo'], message: `Ato ${ato.id}: os atos precisam seguir a ordem crescente do último capítulo, sem repetir (${ato.ultimoCapitulo} não vem depois do ato anterior).` })
    ultimaOrdem = Math.max(ultimaOrdem, ordem)
  }
  const vistos = new Map<string, string>()
  for (const [i, c] of livro.chapters.entries()) {
    const chave = chaveDoCaminho(c.outputPath)
    const outro = vistos.get(chave)
    if (outro) ctx.addIssue({ code: 'custom', path: ['chapters', i, 'outputPath'], message: `Os capítulos ${outro} e ${c.id} têm o mesmo outputPath (${c.outputPath}): um sobrescreveria o outro.` })
    else vistos.set(chave, c.id)
  }
})

// continuidade.json: produto, no git do livro. Guarda o delta de cada capítulo aceito; o acumulado é calculado na leitura.
const continuidadeArquivoSchema = z.object({
  versao: z.literal(1),
  // `registradoPor` (07/12/2026): quem escreveu o delta, para o aviso de item que sumiu nomear; capítulo antigo não tem.
  capitulos: z.array(
    z.object({ chapterId: z.string(), order: z.number().int(), continuity: continuidadeSchema, registradoPor: z.enum(['registrador', 'auditor']).optional() }),
  ),
})
export const capituloAceitoSchema = continuidadeArquivoSchema.shape.capitulos.element
export const ARQUIVO_DE_CONTINUIDADE = 'continuidade.json'

export type CapituloDoLivro = z.infer<typeof capituloSchema>

export function pastaDoLivro(livro: string): string {
  if (!identificador.test(livro)) throw new Error(`Identificador de livro inválido: ${livro}`)
  return join(pastaDosLivros(), livro)
}

/** Resolve um caminho relativo dentro do livro (só texto: não olha o disco) e recusa o que sai dele, inclusive a própria raiz. */
function dentroDoLivro(livro: string, relativo: string): string {
  const raiz = pastaDoLivro(livro)
  const alvo = resolve(raiz, relativo)
  const fora = relative(raiz, alvo)
  if (fora === '' || fora.startsWith('..') || isAbsolute(fora)) throw new Error(`Caminho fora do livro: ${relativo}`)
  return alvo
}

/**
 * Como `dentroDoLivro`, mas confere também o disco: o `realpath` do alvo (ou, se ele ainda não existe, do ancestral mais
 * próximo que existe) precisa ficar dentro do `realpath` da pasta do livro. Pega o symlink que aponta para fora. Um symlink
 * quebrado no alvo é recusado, porque a gravação o seguiria.
 */
async function caminhoSeguro(livro: string, relativo: string): Promise<string> {
  const alvo = dentroDoLivro(livro, relativo)
  const raizReal = await realpath(pastaDoLivro(livro))
  let atual = alvo
  for (;;) {
    let real: string
    try {
      real = await realpath(atual)
    } catch (erro) {
      if ((erro as NodeJS.ErrnoException).code !== 'ENOENT') throw erro
      // Existe como symlink quebrado? Então aponta para onde não dá para provar que é dentro.
      if (await lstat(atual).then(() => true, () => false)) throw new Error(`Caminho fora do livro (symlink quebrado): ${relativo}`)
      const pai = dirname(atual)
      if (pai === atual) throw erro
      atual = pai
      continue
    }
    const fora = relative(raizReal, real)
    if (fora.startsWith('..') || isAbsolute(fora)) throw new Error(`Caminho fora do livro (symlink): ${relativo}`)
    return alvo
  }
}

export async function lerTexto(livro: string, relativo: string): Promise<string> {
  return readFile(await caminhoSeguro(livro, relativo), 'utf-8')
}

export class CapituloInexistente extends Error {}
export class CopiaAutoralInvalidaError extends Error {}

const PASTAS_PROTEGIDAS_COPIA_AUTORAL = ['.git', '.claude', '.omp', '.plot', 'manuscrito', 'rascunhos', 'pareceres', 'revisao/producao']
const ARQUIVOS_PROTEGIDOS_COPIA_AUTORAL = new Set([
  'livro.json',
  'canon.md',
  'continuidade.json',
  'fatos-novos.md',
  'livro-completo.md',
  'relatorio-final.md',
])

function caminhoProtegidoParaCopia(caminhoRelativoPosix: string, protegidos: readonly string[]): boolean {
  const alvo = caminhoRelativoPosix.toLowerCase()
  if (ARQUIVOS_PROTEGIDOS_COPIA_AUTORAL.has(alvo)) return true
  return protegidos.some((p) => {
    const pref = p.toLowerCase()
    return alvo === pref || alvo.startsWith(`${pref}/`)
  })
}

/**
 * Valida e lê uma cópia editada pelo autor dentro da pasta do livro, fora das fontes, do manuscrito e das pastas
 * internas, exigindo alteração em relação ao candidato atual e base formal limpa nas linhas alteradas.
 */
export async function lerCopiaAutoral(
  livro: string,
  arquivoRelativo: string,
  candidatoAtual: string,
): Promise<{ texto: string; caminhoRelativo: string }> {
  const brutoRel = arquivoRelativo.trim()
  if (!brutoRel || isAbsolute(brutoRel)) {
    throw new CopiaAutoralInvalidaError('Informe o caminho relativo da cópia editada dentro da pasta do livro.')
  }
  let alvo: string
  try {
    alvo = await caminhoSeguro(livro, brutoRel)
  } catch (erro) {
    throw new CopiaAutoralInvalidaError(erro instanceof Error ? erro.message : String(erro))
  }
  const st = await stat(alvo).catch(() => undefined)
  if (!st?.isFile()) {
    throw new CopiaAutoralInvalidaError('A cópia editada pelo autor não existe ou não é um arquivo.')
  }
  const raizReal = await realpath(pastaDoLivro(livro))
  const real = await realpath(alvo)
  const relPosix = relative(raizReal, real).replaceAll('\\', '/')
  if (!relPosix || relPosix.startsWith('..') || isAbsolute(relPosix)) {
    throw new CopiaAutoralInvalidaError(`Caminho fora do livro: ${brutoRel}`)
  }

  const definicao = await lerLivro(livro)
  const declarados = [
    ...definicao.planejamento.map((r) => r.path),
    ...definicao.capitulos.flatMap((c) => [
      c.outputPath,
      ...c.voiceRefs.map((r) => r.path),
      ...c.reviewRefs.map((r) => r.path),
      ...c.styleSamples.map((r) => r.path),
      ...c.plan.map((r) => r.path),
    ]),
  ]
  const protegidos = [...PASTAS_PROTEGIDAS_COPIA_AUTORAL]
  for (const refPath of declarados) {
    protegidos.push(chaveDoCaminho(refPath))
    try {
      const refReal = await realpath(dentroDoLivro(livro, refPath))
      const refRel = relative(raizReal, refReal).replaceAll('\\', '/')
      if (refRel && !refRel.startsWith('..') && !isAbsolute(refRel)) protegidos.push(refRel)
    } catch {
      // Referência opcional/inexistente já coberta pela forma declarada.
    }
  }
  if (caminhoProtegidoParaCopia(relPosix, protegidos)) {
    throw new CopiaAutoralInvalidaError('Use uma cópia separada, fora das fontes, do manuscrito e das pastas internas do livro.')
  }

  const texto = (await readFile(real, 'utf-8')).replace(/\r\n?/g, '\n')
  if (!texto.trim()) {
    throw new CopiaAutoralInvalidaError('A cópia editada pelo autor precisa conter prosa não vazia.')
  }
  if (texto === candidatoAtual.replace(/\r\n?/g, '\n')) {
    throw new CopiaAutoralInvalidaError('A cópia não foi alterada em relação ao candidato; use "aceitar".')
  }
  const ocorrencias = conferirBaseFormal(texto, definicao.idioma, candidatoAtual, definicao.baseFormal)
  if (ocorrencias.length > 0) {
    throw new CopiaAutoralInvalidaError(`A cópia editada viola a base formal nas linhas alteradas:\n${listaDeOcorrencias(ocorrencias)}`)
  }
  return { texto, caminhoRelativo: relPosix }
}

type Referencia = z.infer<typeof referenciaSchema>
/** `primeiras` e depois `demais`, sem repetir a mesma referência (caminho normalizado, recorte e papel). */
function unirReferencias(primeiras: readonly Referencia[], demais: readonly Referencia[]): Referencia[] {
  const vistas = new Set<string>()
  return [...primeiras, ...demais].filter((r) => {
    const chave = `${chaveDoCaminho(r.path)}#${r.section ?? ''}@${r.lines ? `${r.lines.start}-${r.lines.end}` : ''}!${r.papel ?? ''}`
    if (vistas.has(chave)) return false
    vistas.add(chave)
    return true
  })
}

/** Livro lido do `livro.json`: idioma e capítulos em ordem. Lança se o arquivo falta ou não é válido. */
export async function lerLivro(livro: string) {
  const bruto: unknown = JSON.parse(await lerTexto(livro, 'livro.json'))
  const definicao = livroSchema.parse(bruto)
  return {
    idioma: definicao.language,
    capitulos: [...definicao.chapters]
      .sort((a, b) => a.order - b.order)
      .map((c) => ({ ...c, voiceRefs: unirReferencias(definicao.voice, c.voiceRefs) })),
    pessoas: definicao.pessoas,
    limiares: definicao.lembretes,
    lembretesIntencionais: definicao.lembretesIntencionais,
    atos: definicao.atos,
    planejamento: definicao.planning,
    baseFormal: {
      pontoEVirgula: definicao.baseFormal.pontoEVirgula ?? true,
      travessaoInciso: definicao.baseFormal.travessaoInciso ?? true,
    } satisfies ConfigBaseFormal,
    titulosDeVozSoParaRevisao: definicao.titulosDeVozSoParaRevisao,
    calibracaoPorNarrador: definicao.calibracaoPorNarrador,
  }
}

/** O ato `ato` (id de um ato do `livro.json`, ou `"livro"`) e os capítulos que ele cobre, em ordem. */
export async function capitulosDoAto(livro: string, ato: string) {
  const { capitulos, atos } = await lerLivro(livro)
  if (ato === 'livro') return { ato: 'livro', titulo: undefined as string | undefined, capitulos }
  const indice = atos.findIndex((a) => a.id === ato)
  if (indice < 0) throw new AtoInexistente(`O ato "${ato}" não existe em ${livro}/livro.json (atos: ${atos.map((a) => a.id).join(', ') || 'nenhum'}; use "livro" para o livro inteiro)`)
  const ordemDe = (id: string) => capitulos.find((c) => c.id === id)!.order
  const fim = ordemDe(atos[indice]!.ultimoCapitulo)
  const inicio = indice > 0 ? ordemDe(atos[indice - 1]!.ultimoCapitulo) : -Infinity
  return { ato, titulo: atos[indice]!.titulo, capitulos: capitulos.filter((c) => c.order > inicio && c.order <= fim) }
}

export class AtoInexistente extends Error {}

/**
 * Carta ao escritor do ato mais recente já fechado antes do capítulo de ordem `ordemDoCapitulo` (o `ultimoCapitulo` do ato vem
 * antes dele), tirada da seção `## Carta ao escritor` de `pareceres/atos/<ato>.md` e, se existir, de `<ato>-segundo-leitor.md`. Sem ato assim, sem parecer ou sem a seção,
 * `undefined`: o dossiê fica como está. O parecer do ato `livro` (portão final) não entra.
 */
export async function cartaDoLivroAteAqui(livro: string, ordemDoCapitulo: number): Promise<string | undefined> {
  const { capitulos, atos } = await lerLivro(livro)
  const ordemDe = (id: string) => capitulos.find((c) => c.id === id)?.order
  const fechado = atos
    .filter((a) => a.id !== 'livro')
    .map((a) => ({ id: a.id, ordem: ordemDe(a.ultimoCapitulo) }))
    .filter((a): a is { id: string; ordem: number } => a.ordem !== undefined && a.ordem < ordemDoCapitulo)
    .sort((x, y) => y.ordem - x.ordem)[0]
  if (!fechado) return undefined
  // A carta do revisor de ato e, se o segundo leitor (agy) chegou a ler o ato, a dele: uma depois da outra.
  const cartaDe = async (arquivo: string) => {
    const parecer = await lerTexto(livro, posix.join('pareceres', 'atos', arquivo)).catch((erro: NodeJS.ErrnoException) => {
      if (erro.code === 'ENOENT') return undefined
      throw erro
    })
    return parecer === undefined ? undefined : cartaAoEscritorDoParecer(parecer)
  }
  return juntarCartas([await cartaDe(`${fechado.id}.md`), await cartaDe(`${fechado.id}-segundo-leitor.md`)])
}

/** Revisões que a aceitação do capítulo deixa pendentes: o id de cada ato que ele fecha e `"livro"` se for o último capítulo. */
export async function revisoesPendentes(livro: string, capitulo: string): Promise<string[]> {
  const { capitulos, atos } = await lerLivro(livro)
  const alvo = capitulos.find((c) => c.id === capitulo)
  if (!alvo) return []
  const pendentes = atos.filter((a) => a.ultimoCapitulo === capitulo).map((a) => a.id)
  if (capitulos[capitulos.length - 1]!.id === alvo.id) pendentes.push('livro')
  return pendentes
}

export async function lerDefinicao(livro: string, capitulo: string) {
  const { idioma, capitulos, pessoas, limiares, lembretesIntencionais, planejamento, baseFormal, titulosDeVozSoParaRevisao, calibracaoPorNarrador } = await lerLivro(livro)
  const indice = capitulos.findIndex((c) => c.id === capitulo)
  if (indice < 0) throw new CapituloInexistente(`Capítulo ${capitulo} não existe em ${livro}/livro.json`)
  return {
    idioma,
    capitulo: capitulos[indice]!,
    anterior: capitulos[indice - 1],
    proximo: capitulos[indice + 1] as CapituloDoLivro | undefined,
    pessoas,
    limiares,
    lembretesIntencionais,
    planejamento,
    baseFormal,
    titulosDeVozSoParaRevisao,
    calibracaoPorNarrador,
  }
}

export async function existe(livro: string, relativo: string): Promise<boolean> {
  const alvo = await caminhoSeguro(livro, relativo)
  return stat(alvo).then(() => true, () => false)
}

/** Deltas de continuidade dos capítulos aceitos, ou lista vazia se o livro ainda não tem o arquivo. */
export async function lerContinuidade(livro: string): Promise<CapituloAceito[]> {
  const texto = await lerTexto(livro, ARQUIVO_DE_CONTINUIDADE).catch((erro: NodeJS.ErrnoException) => {
    if (erro.code === 'ENOENT') return undefined
    throw erro
  })
  return texto === undefined ? [] : continuidadeArquivoSchema.parse(JSON.parse(texto)).capitulos
}

/** Trecho de um .md que começa na linha de título igual a `titulo` e vai até o próximo título do mesmo nível ou acima. */
export function extrairSecao(texto: string, titulo: string): string {
  const linhas = texto.split('\n')
  const nivel = (linha: string) => /^(#{1,6})\s/.exec(linha)?.[1]?.length
  const inicio = linhas.findIndex((linha) => linha.trim() === titulo.trim())
  if (inicio < 0) throw new Error(`Seção não encontrada: ${titulo}`)
  const nivelInicial = nivel(linhas[inicio]!)
  if (!nivelInicial) throw new Error(`A seção pedida não é um título Markdown: ${titulo}`)
  let fim = linhas.length
  for (let i = inicio + 1; i < linhas.length; i++) {
    const n = nivel(linhas[i]!)
    if (n !== undefined && n <= nivelInicial) {
      fim = i
      break
    }
  }
  return linhas.slice(inicio, fim).join('\n').trim()
}

export type Recorte = { section?: string; lines?: { start: number; end: number } }

/** Linhas (1-based, inclusivas) de `texto` no intervalo declarado; o fim além do arquivo é cortado no fim dele. */
export function extrairLinhas(texto: string, linhas: { start: number; end: number }): string {
  const todas = texto.split('\n')
  return todas.slice(linhas.start - 1, linhas.end).join('\n').trim()
}

/** O recorte de uma referência sobre o texto inteiro do arquivo: seção, intervalo de linhas ou arquivo todo. */
export function recortarReferencia(texto: string, ref: Recorte): string {
  if (ref.section) return extrairSecao(texto, ref.section)
  if (ref.lines) return extrairLinhas(texto, ref.lines)
  return texto.trim()
}

/** Sufixo do título da seção no dossiê para a referência: recorte declarado e papel, quando houver. */
export function sufixoDeReferencia(ref: Referencia): string {
  const recorte = ref.section ? ` (${ref.section})` : ref.lines ? ` (linhas ${ref.lines.start}–${ref.lines.end})` : ''
  return `${recorte}${ref.papel ? ` [papel: ${ref.papel}]` : ''}`
}

async function lerReferencia(livro: string, ref: z.infer<typeof referenciaSchema>): Promise<string> {
  return recortarReferencia(await lerTexto(livro, ref.path), ref)
}

/** Quantas palavras do fim do capítulo anterior aceito entram no dossiê. Escolha do motor, não do plano. */
export const PALAVRAS_DO_FIM_ANTERIOR = 600

function ultimasPalavras(texto: string, quantas: number): string {
  const paragrafos = texto.trim().split(/\n[ \t]*\n/u)
  const escolhidos: string[] = []
  let total = 0
  for (let i = paragrafos.length - 1; i >= 0 && total < quantas; i--) {
    escolhidos.unshift(paragrafos[i]!)
    total += paragrafos[i]!.split(/\s+/u).filter(Boolean).length
  }
  return escolhidos.join('\n\n')
}

/**
 * CRITÉRIO ÚNICO de "capítulo aceito", para os ecos, a continuidade e os finais de capítulo do dossiê: o capítulo tem
 * manuscrito em `outputPath`. Escolhido porque é o que o `promover` grava primeiro e o que o autor traz pronto num
 * livro que já tem capítulos aceitos; `continuidade.json` não serve de critério porque um livro assim não o tem, e
 * a entrada dele pode sobrar de um manuscrito que saiu do livro. Devolve os aceitos com o texto, em ordem.
 */
export async function lerAceitos(livro: string) {
  const { capitulos } = await lerLivro(livro)
  const aceitos: { capitulo: string; ordem: number; pov?: string; texto: string }[] = []
  for (const c of capitulos) {
    const texto = await lerTexto(livro, c.outputPath).catch((erro: NodeJS.ErrnoException) => {
      if (erro.code === 'ENOENT') return undefined
      throw erro
    })
    if (texto !== undefined) aceitos.push({ capitulo: c.id, ordem: c.order, pov: c.pov, texto })
  }
  return aceitos
}

/**
 * Calibração por narrador: o capítulo é o primeiro do seu narrador (`pov`) a ser aceito, isto é, nenhum outro capítulo
 * do mesmo `pov` tem manuscrito. Capítulo sem `pov` não calibra, e `calibracaoPorNarrador: false` no `livro.json` desliga.
 * O critério de "aceito" é o de `lerAceitos` (manuscrito em `outputPath`).
 */
export async function capituloDeCalibracao(livro: string, capitulo: string): Promise<{ calibrar: boolean; pov?: string }> {
  const { capitulo: cap, calibracaoPorNarrador } = await lerDefinicao(livro, capitulo)
  if (!calibracaoPorNarrador || !cap.pov) return { calibrar: false, ...(cap.pov ? { pov: cap.pov } : {}) }
  const jaTemAceito = (await lerAceitos(livro)).some((a) => a.capitulo !== capitulo && a.pov === cap.pov)
  return { calibrar: !jaTemAceito, pov: cap.pov }
}

/** Capítulos aceitos (manuscrito presente) anteriores a `capitulo`, com o texto: a fronteira dos ecos declarados pelo escritor. */
export async function aceitosAnteriores(livro: string, capitulo: string) {
  const { capitulo: cap } = await lerDefinicao(livro, capitulo)
  return (await lerAceitos(livro)).filter((a) => a.ordem < cap.order).map(({ capitulo, ordem, texto }) => ({ capitulo, ordem, texto }))
}

/** Deltas de continuidade só dos capítulos aceitos (manuscrito presente): entrada sem manuscrito é ignorada. */
async function lerContinuidadeDosAceitos(livro: string, aceitos: { capitulo: string }[]): Promise<CapituloAceito[]> {
  const ids = new Set(aceitos.map((a) => a.capitulo))
  return (await lerContinuidade(livro)).filter((c) => ids.has(c.chapterId))
}

export type Dossie = {
  texto: string
  idioma: string
  titulo: string
  faixa: { min: number; max: number }
  intimate: boolean
  sceneIds: string[]
  saidaRelativa: string
  /** Capítulos já aceitos (`continuidade.json`) e a ordem deste capítulo: com eles se calcula a continuidade que entrou no dossiê, para validar o parecer do auditor. */
  aceitos: CapituloAceito[]
  /** Proibições da base formal que valem neste livro, declaradas no `livro.json` (`baseFormal`). */
  baseFormal: ConfigBaseFormal
  ordem: number
}

/**
 * Dossiê: voz, cânone, planejamento, plano do capítulo, a continuidade acumulada dos capítulos já aceitos
 * (`continuidade.json`), o final do capítulo anterior aceito (o manuscrito dele existe) e, se o último capítulo aceito do
 * mesmo narrador (`pov`) não for esse anterior, também o final dele: o capítulo anterior dá a sequência dos fatos, e o do
 * mesmo narrador dá a voz em que o escritor continua ("siga o padrão dos capítulos aceitos do mesmo narrador", prompt do
 * escritor). Os ecos não se filtram por narrador: um fato visto por outro narrador continua valendo.
 */
export async function montarDossie(livro: string, capitulo: string): Promise<Dossie> {
  const { idioma, capitulo: cap, anterior, proximo, pessoas, limiares, lembretesIntencionais, planejamento, baseFormal, titulosDeVozSoParaRevisao } = await lerDefinicao(livro, capitulo)
  const partes: string[] = []
  const conhecidos = pessoas.flatMap((p) => [p.nome, ...(p.apelidos ?? [])]).join(', ')
  partes.push(
    `# Capítulo\n\nID: ${cap.id}\nTítulo: ${cap.title}\n` +
      (cap.pov ? `Narrador: ${cap.pov}\n` : '') +
      `Idioma do livro: ${idioma}\n` +
      `${linhaConfigBaseFormal(baseFormal)}\n` +
      (titulosDeVozSoParaRevisao.length ? `Seções da voz só para revisão: ${JSON.stringify(titulosDeVozSoParaRevisao)}\n` : '') +
      (conhecidos ? `Personagens conhecidos: ${conhecidos}\n` : '') +
      (cap.sceneIds.length
        ? `Cenas previstas (sceneId): ${cap.sceneIds.join(', ')}`
        : 'Cenas: o plano deste capítulo não declara cenas por ID; o plano do capítulo, inteiro, é a referência.'),
  )
  partes.push(`# VOZ\n\n${(await Promise.all(cap.voiceRefs.map((ref) => lerReferencia(livro, ref)))).join('\n\n')}`)
  if (cap.styleSamples.length) {
    partes.push(`# Exemplos de referência da voz\n\n${(await Promise.all(cap.styleSamples.map((ref) => lerReferencia(livro, ref)))).join('\n\n')}`)
  }
  if (cap.reviewRefs.length) {
    partes.push(`# Referências de revisão\n\n${(await Promise.all(cap.reviewRefs.map((ref) => lerReferencia(livro, ref)))).join('\n\n')}`)
  }
  partes.push(`# CANON\n\n${await lerTexto(livro, 'CANON.md').then((t) => t.trim())}`)
  const chaveRef = (ref: Referencia) => `${chaveDoCaminho(ref.path)}#${ref.section ?? ''}@${ref.lines ? `${ref.lines.start}-${ref.lines.end}` : ''}!${ref.papel ?? ''}`
  const doPlano = new Set(cap.plan.map(chaveRef))
  for (const ref of planejamento.filter((r) => !doPlano.has(chaveRef(r)))) {
    partes.push(`# Planejamento do livro: ${ref.path}${sufixoDeReferencia(ref)}\n\n${await lerReferencia(livro, ref)}`)
  }
  const textosDoPlano: string[] = []
  const textosDasSecoes: string[] = []
  for (const ref of cap.plan) {
    const texto = await lerReferencia(livro, ref)
    textosDoPlano.push(texto)
    if (ref.section || ref.lines) textosDasSecoes.push(texto)
    partes.push(`# Plano: ${ref.path}${sufixoDeReferencia(ref)}\n\n${texto}`)
  }
  const batidas = await lerBatidasDoLivro(livro, cap.id, cap.beatsPath)
  if (batidas) {
    textosDasSecoes.push(batidas.markdown)
    partes.push(`# Batidas do capítulo: ${batidas.caminho}\n\n${batidas.markdown}`)
  }
  const aceitosComTexto = await lerAceitos(livro)
  const aceitos = await lerContinuidadeDosAceitos(livro, aceitosComTexto)
  if (aceitos.some((c) => c.order < cap.order)) {
    partes.push(`# CONTINUIDADE aceita até o capítulo anterior\n\n${formatarContinuidadeCompacta(projetarContinuidade(aceitos, cap.order))}`)
  }
  const acumulada = acumularContinuidade(aceitos, { antesDaOrdem: cap.order })
  const paginas = secaoPaginas(acumulada)
  if (paginas) partes.push(paginas)
  const lembretes = lembretesDoCapitulo({
    chapter: { chapterId: cap.id, order: cap.order },
    continuity: acumulada,
    anteriores: aceitosComTexto.map((a) => ({ chapterId: a.capitulo, order: a.ordem, text: a.texto })),
    pessoas,
    options: { limiares, intentionalKeys: lembretesIntencionais.map((l) => l.chave) },
  })
  if (lembretes.length) partes.push(`# Lembretes (operacionais, não são base de achado)\n\n${lembretes.map((l) => `- ${l.texto}`).join('\n')}`)
  // Consultas dos ecos: as cenas, se o livro as declara e o plano tem um bloco por ID; senão, os parágrafos do plano do
  // capítulo. Esse plano são as seções declaradas em `plan` (as do capítulo); arquivo inteiro, como a concepção do
  // livro, só entra se nenhuma referência declara seção.
  const cenas = cenasDoPlano(textosDoPlano.join('\n\n'), cap.sceneIds).map((c) => ({ titulo: `Cena ${c.id}`, texto: c.texto }))
  const ecos = await secaoDeEcos(clienteDoBanco(), {
    livro,
    aceitosAnteriores: aceitosComTexto.filter((a) => a.ordem < cap.order),
    consultas: cenas.length ? cenas : blocosDoPlano((textosDasSecoes.length ? textosDasSecoes : textosDoPlano).join('\n\n')),
  })
  if (ecos) partes.push(ecos)
  // Carta do leitor que leu o livro em sequência até o último ato fechado (revisão de ato): só o escritor a recebe (dossieParaEscritor).
  const carta = await cartaDoLivroAteAqui(livro, cap.order)
  if (carta) partes.push(`${TITULO_CARTA_NO_DOSSIE}\n\n${carta}`)
  if (anterior) {
    const fim = aceitosComTexto.find((a) => a.capitulo === anterior.id)?.texto
    if (fim) partes.push(`# Final do capítulo anterior (${anterior.id}), já aceito\n\n${ultimasPalavras(fim, PALAVRAS_DO_FIM_ANTERIOR)}`)
  }
  const doNarrador = cap.pov ? aceitosComTexto.filter((a) => a.ordem < cap.order && a.pov === cap.pov).at(-1) : undefined
  if (doNarrador && doNarrador.capitulo !== anterior?.id) {
    partes.push(`# Final do último capítulo aceito do mesmo narrador (${doNarrador.capitulo}, ${cap.pov})\n\n${ultimasPalavras(doNarrador.texto, PALAVRAS_DO_FIM_ANTERIOR)}`)
  }
  // plano dele que o livro.json declara. Vai para quem precisa (auditores); o dossiê do escritor o tira (dossieParaEscritor).
  if (proximo) {
    const secoes: string[] = []
    for (const ref of proximo.plan.filter((r) => r.section || r.lines)) {
      secoes.push(`## Plano: ${ref.path}${sufixoDeReferencia(ref)}\n\n${await lerReferencia(livro, ref)}`)
    }
    const meta = { chapterId: proximo.id, chapterOrder: proximo.order, title: proximo.title || null, outputPath: proximo.outputPath }
    partes.push(
      `# Próximo capítulo planejado\n\nO fecho deste capítulo prepara a entrada do seguinte; os acontecimentos do seguinte não se antecipam aqui.\n\n${JSON.stringify(meta, null, 2)}` +
        (secoes.length ? `\n\n${secoes.join('\n\n')}` : ''),
    )
  }
  return {
    texto: partes.join('\n\n'),
    idioma,
    titulo: cap.title,
    faixa: cap.wordRange,
    sceneIds: cap.sceneIds,
    saidaRelativa: cap.outputPath,
    intimate: cap.intimate,
    aceitos,
    baseFormal,
    ordem: cap.order,
  }
}

/**
 * Cerca do escritor-agente (PLANO-PROSA-VIVA Passo 1): JSON de `--settings` com o livro só de leitura
 * (Write/Edit negados na pasta do livro), leitura negada em `.git/`, rascunhos, pareceres, pastas de
 * descarte e nos capítulos de ordem igual ou maior que o atual. A sintaxe de caminho absoluto nas
 * regras é `//<absoluto>` (provado na CLI real em 09/12/2026); o confinamento à pasta de trabalho e ao
 * `--add-dir` vem do `--restricted`. Com `pastaDaRun`, leva também o hook PostToolUse que devolve ao escritor a contagem
 * do `rascunho.md` da run e o mínimo e o máximo do capítulo (hook-contagem.ts).
 */
export async function settingsEscritorAgente(livro: string, capitulo: string, pastaDaRun?: string): Promise<string> {
  const pasta = pastaDoLivro(livro)
  const def = await lerDefinicao(livro, capitulo)
  const { capitulos } = await lerLivro(livro)
  const abs = (relativo: string) => `//${join(pasta, relativo).replaceAll('\\', '/')}`
  const deny: string[] = [`Write(${abs('**')})`, `Edit(${abs('**')})`]
  const pastasNegadas = ['.git', 'rascunhos', 'pareceres']
  try {
    for (const entrada of await readdir(pasta, { withFileTypes: true })) {
      if (entrada.isDirectory() && entrada.name.startsWith('descartados')) pastasNegadas.push(entrada.name)
    }
  } catch {}
  for (const pastaNegada of pastasNegadas) {
    for (const ferramenta of ['Read', 'Grep', 'Glob']) deny.push(`${ferramenta}(${abs(`${pastaNegada}/**`)})`)
  }
  for (const cap of capitulos) {
    if (cap.order < def.capitulo.order) continue
    for (const ferramenta of ['Read', 'Grep', 'Glob']) deny.push(`${ferramenta}(${abs(cap.outputPath)})`)
    // Batidas de capítulo futuro: o escritor não escreve o capítulo de hoje olhando o de amanhã.
    if (cap.order > def.capitulo.order) {
      const b = await lerBatidasDoLivro(livro, cap.id, cap.beatsPath)
      if (b) for (const ferramenta of ['Read', 'Grep', 'Glob']) deny.push(`${ferramenta}(${abs(b.caminho)})`)
    }
  }
  // Arquivo de plano que o livro declara com recorte (seção ou linhas) ou como ledger traz os outros capítulos e as
  // promessas do livro inteiro: o escritor recebe só o recorte dele no dossiê, e o arquivo inteiro fica fechado.
  const fechados = new Set<string>()
  for (const cap of capitulos) {
    for (const r of [...cap.plan, ...def.planejamento]) {
      if (r.section || r.lines || r.papel === 'ledger') fechados.add(r.path)
    }
  }
  for (const caminho of fechados) {
    for (const ferramenta of ['Read', 'Grep', 'Glob']) deny.push(`${ferramenta}(${abs(caminho)})`)
  }
  return JSON.stringify({
    permissions: {
      allow: ['Read(**)', 'Grep(**)', 'Glob(**)', 'Write(**)', 'Edit(**)'],
      deny,
    },
    ...(pastaDaRun ? { hooks: hooksDoEscritorAgente(def.capitulo.wordRange, join(pastaDaRun, 'rascunho.md')) } : {}),
  })
}

/**
 * Cerca do revisor de ato (Opus pelo `claude`): lê a pasta do livro e não escreve nada. Mesma sintaxe de caminho de
 * `settingsEscritorAgente` (`//<absoluto>`); Write e Edit negados em tudo (o `--tools` do papel já nem os lista) e leitura
 * negada em `.git/`, rascunhos, pareceres (o dele mesmo, de voltas anteriores) e pastas de descarte. A regra `Read(...)`
 * vale também para Grep e Glob (doc da CLI). O confinamento à pasta vem do `--restricted` + `--add-dir`.
 */
export async function settingsRevisorDeAto(raizDoLivro: string): Promise<string> {
  const abs = (relativo: string) => `//${join(raizDoLivro, relativo).replaceAll('\\', '/')}`
  const deny: string[] = ['Write', 'Edit', 'NotebookEdit', 'Bash', `Write(${abs('**')})`, `Edit(${abs('**')})`]
  const pastasNegadas = ['.git', 'rascunhos', 'pareceres']
  try {
    for (const entrada of await readdir(raizDoLivro, { withFileTypes: true })) {
      if (entrada.isDirectory() && entrada.name.startsWith('descartados')) pastasNegadas.push(entrada.name)
    }
  } catch {}
  for (const pastaNegada of pastasNegadas) {
    for (const ferramenta of ['Read', 'Grep', 'Glob']) deny.push(`${ferramenta}(${abs(`${pastaNegada}/**`)})`)
  }
  return JSON.stringify({ permissions: { allow: ['Read(**)', 'Grep(**)', 'Glob(**)'], deny } })
}

/**
 * Segunda camada do dossiê do escritor-agente: índice com o caminho absoluto de tudo que o `livro.json`
 * declara (planejamento geral, plano e voz do capítulo) e dos capítulos aceitos anteriores, para o
 * agente ler sob demanda. O núcleo continua no `dossie.md` montado por `montarDossie`.
 */
export async function montarIndiceAgente(livro: string, capitulo: string): Promise<string> {
  const pasta = pastaDoLivro(livro)
  const def = await lerDefinicao(livro, capitulo)
  const { capitulos } = await lerLivro(livro)
  const abs = (relativo: string) => join(pasta, relativo).replaceAll('\\', '/')
  // Referência com recorte ou ledger: o conteúdo já está no dossiê e o arquivo inteiro fica fechado pela cerca.
  const ref = (r: Referencia) =>
    r.section || r.lines || r.papel === 'ledger'
      ? `- ${r.path}${sufixoDeReferencia(r)}: só o recorte deste capítulo, já no dossie.md`
      : `- ${abs(r.path)}${sufixoDeReferencia(r)}`
  const linhas: string[] = [
    '# Índice do livro',
    '',
    `Raiz do livro: ${pasta}`,
    'Leia sob demanda o que faltar para a cena; os capítulos aceitos anteriores são a referência de voz e de ecos.',
  ]
  if (def.planejamento.length) linhas.push('', '## Planejamento geral do livro', ...def.planejamento.map(ref))
  linhas.push('', `## Plano e voz do capítulo ${capitulo}`, ...def.capitulo.plan.map(ref), ...def.capitulo.voiceRefs.map(ref))
  const batidas = await lerBatidasDoLivro(livro, capitulo, def.capitulo.beatsPath)
  if (batidas) linhas.push(`- Batidas do capítulo: ${abs(batidas.caminho)}`)
  const anteriores: string[] = []
  for (const cap of capitulos) {
    if (cap.order >= def.capitulo.order || !(await existe(livro, cap.outputPath))) continue
    const b = await lerBatidasDoLivro(livro, cap.id, cap.beatsPath)
    anteriores.push(`- ${cap.id}: ${abs(cap.outputPath)}${b ? ` (batidas: ${abs(b.caminho)})` : ''}`)
  }
  if (anteriores.length) linhas.push('', '## Capítulos aceitos anteriores', ...anteriores)
  return linhas.join('\n')
}

async function gravarAtomico(livro: string, relativo: string, conteudo: string): Promise<void> {
  const destino = await caminhoSeguro(livro, relativo)
  await mkdir(dirname(destino), { recursive: true })
  // `wx`: falha se o temporário já existe (inclusive como symlink), em vez de escrever por cima ou através dele.
  const temporario = `${destino}.${process.pid}.${randomUUID()}.tmp`
  const arquivo = await open(temporario, 'wx')
  try {
    try {
      await arquivo.writeFile(conteudo, 'utf-8')
      await arquivo.sync()
    } finally {
      await arquivo.close()
    }
    await rename(temporario, destino)
  } catch (erro) {
    await rm(temporario, { force: true })
    throw erro
  }
}

/**
 * Junta os achados `optional` dos pareceres desta run (`arquivosDaRun`) cujo trecho ainda está no texto aceito e
 * grava a lista em `pareceres/<cap>/opcionais-em-aberto.md`, para o autor e para o relatório final. O revisor só
 * aplica os `required`; sem isto os opcionais somem. Devolve o caminho e a quantidade, ou `undefined` se não sobrou nenhum.
 */
export async function gravarOpcionaisEmAberto(
  livro: string,
  capitulo: string,
  texto: string,
  arquivosDaRun: string[],
): Promise<{ arquivo: string; quantidade: number } | undefined> {
  const vistos = new Map<string, { id: string; origem: string; problema: string; instrucao: string; trecho: string }>()
  for (const caminho of arquivosDaRun) {
    if (!caminho.startsWith(`pareceres/${capitulo}/`) || !caminho.endsWith('.json')) continue
    if (!(await existe(livro, caminho))) continue
    let parecer: unknown
    try {
      parecer = JSON.parse(await lerTexto(livro, caminho))
    } catch {
      continue
    }
    const achados = (parecer as { findings?: unknown }).findings
    if (!Array.isArray(achados)) continue
    for (const a of achados as Array<Record<string, unknown>>) {
      if (a.severity !== 'optional' || typeof a.issue !== 'string') continue
      const ev = a.evidence as { kind?: string; quote?: string } | undefined
      const trecho = ev?.kind === 'candidate' && typeof ev.quote === 'string' ? ev.quote : ''
      if (trecho && !texto.includes(trecho)) continue
      const chave = trecho || a.issue
      // A mesma numeração (O1, O2...) volta em cada auditoria: o título leva a rodada de origem para não confundir.
      const origem = posix.basename(caminho, '.json')
      vistos.set(chave, { id: String(a.id ?? ''), origem, problema: a.issue, instrucao: String(a.instruction ?? ''), trecho })
    }
  }
  if (vistos.size === 0) return undefined
  const linhas = [`# Achados opcionais em aberto: ${capitulo}`, '', 'O auditor apontou como opcionais e o trecho continua no texto aceito. O motor não os aplica.', '']
  for (const v of vistos.values()) {
    linhas.push(`## ${v.id} (${v.origem})`, '')
    if (v.trecho) linhas.push(`- **Trecho:** "${v.trecho}"`)
    linhas.push(`- **Problema:** ${v.problema}`)
    if (v.instrucao) linhas.push(`- **Sugestão:** ${v.instrucao}`)
    linhas.push('')
  }
  const relativo = join('pareceres', capitulo, 'opcionais-em-aberto.md')
  await gravarAtomico(livro, relativo, linhas.join('\n'))
  return { arquivo: relativo, quantidade: vistos.size }
}

export const ARQUIVO_DE_FATOS_NOVOS = 'fatos-novos.md'
const CABECALHO_FATOS_NOVOS = [
  '# Fatos novos fora do CANON',
  '',
  'O registrador da memória achou estes fatos no texto aceito e não no CANON. Decida o que vai para o CANON e o que sai do texto. O motor não para por eles.',
]

/**
 * Grava em `fatos-novos.md`, na raiz do livro, os fatos ativos do delta marcados `foraDoCanon`, numa seção `## <capítulo>`
 * com enunciado e citação (tarefa de 07/12/2026). A seção do capítulo substitui a anterior dele, e as dos outros capítulos
 * ficam: o arquivo acumula por capítulo e a regravação é repetível. Capítulo sem fato novo perde a seção. Devolve o caminho
 * relativo quando o arquivo existe depois da gravação, para entrar no commit do aceite.
 */
export async function gravarFatosNovos(livro: string, capitulo: string, delta: DeltaDeContinuidade): Promise<string | undefined> {
  const fatos = delta.facts.filter((f) => f.status === 'active' && f.foraDoCanon)
  const atual = (await existe(livro, ARQUIVO_DE_FATOS_NOVOS)) ? await lerTexto(livro, ARQUIVO_DE_FATOS_NOVOS) : undefined
  if (atual === undefined && !fatos.length) return undefined
  const secoes = new Map<string, string>()
  if (atual !== undefined) {
    const partes = `\n${atual}`.split(/\n(?=## )/u).slice(1)
    for (const parte of partes) {
      const titulo = parte.slice(3, parte.indexOf('\n') < 0 ? undefined : parte.indexOf('\n')).trim()
      secoes.set(titulo, parte.trimEnd())
    }
  }
  if (fatos.length) {
    const linhas = [`## ${capitulo}`, '']
    for (const f of fatos) linhas.push(`- **${f.id}:** ${f.statement.replace(/\s+/gu, ' ').trim()}`, `  - Trecho: "${f.quote.replace(/\s+/gu, ' ').trim()}"`)
    secoes.set(capitulo, linhas.join('\n'))
  } else {
    secoes.delete(capitulo)
  }
  const conteudo = [...CABECALHO_FATOS_NOVOS, ...[...secoes.values()].flatMap((s) => ['', s])].join('\n')
  await gravarAtomico(livro, ARQUIVO_DE_FATOS_NOVOS, `${conteudo}\n`)
  return ARQUIVO_DE_FATOS_NOVOS
}

/**
 * `gravarFatosNovos` e a promoção como uma coisa só: `promover` recebe o caminho do `fatos-novos.md` para pô-lo no mesmo
 * commit do capítulo. Se a promoção falha (continuidade global quebrada, git), o arquivo volta ao que era antes, ou some
 * se não existia, para não ficar alteração dele fora de commit. O erro sobe.
 */
export async function promoverComFatosNovos<T>(
  livro: string,
  capitulo: string,
  delta: DeltaDeContinuidade,
  promover: (fatosNovos: string | undefined) => Promise<T>,
): Promise<T> {
  const antes = (await existe(livro, ARQUIVO_DE_FATOS_NOVOS)) ? await lerTexto(livro, ARQUIVO_DE_FATOS_NOVOS) : undefined
  const fatosNovos = await gravarFatosNovos(livro, capitulo, delta)
  try {
    return await promover(fatosNovos)
  } catch (erro) {
    if (antes !== undefined) await gravarAtomico(livro, ARQUIVO_DE_FATOS_NOVOS, antes)
    else await rm(await caminhoSeguro(livro, ARQUIVO_DE_FATOS_NOVOS), { force: true })
    throw erro
  }
}

/**
 * Guarda os rascunhos e pareceres soltos (fora do git) que outra run deixou em `rascunhos/<cap>/` e `pareceres/<cap>/`,
 * movendo-os para `<pasta>/<cap>/anteriores/<run>/`, antes que esta run grave por cima com os mesmos nomes
 * (`rodada-NN`). Achado 8 da auditoria contra o Bun (06/12/2026): uma segunda run sobrescreveu a rodada-04 do P02 do livro
 * real; no Bun cada tentativa tinha a pasta de trabalho dela (`getWorkDir`). O que está no git
 * fica: a história guarda a versão anterior. Devolve os caminhos novos.
 */
export async function arquivarArtefatosSoltos(livro: string, capitulo: string, sessaoId: string): Promise<string[]> {
  if (!identificador.test(capitulo)) throw new Error(`Identificador de capítulo inválido: ${capitulo}`)
  const destino = sessaoId.replace(/[^A-Za-z0-9-]/g, '').slice(0, 8) || 'run'
  const soltos = (await git(livro, ['ls-files', '--others', '-z', '--', `rascunhos/${capitulo}/`, `pareceres/${capitulo}/`]))
    .split('\0')
    .filter((c) => c && !c.split('/').includes('anteriores'))
  const movidos: string[] = []
  for (const caminho of soltos) {
    const [pasta, , ...resto] = caminho.split('/')
    const novo = posix.join(pasta!, capitulo, 'anteriores', `antes-de-${destino}`, ...resto)
    await mkdir(dirname(join(pastaDoLivro(livro), novo)), { recursive: true })
    await rename(join(pastaDoLivro(livro), caminho), join(pastaDoLivro(livro), novo))
    movidos.push(novo)
  }
  return movidos
}

/** Rascunho de uma rodada (a rodada 0 é a escrita inicial). Produto: nada lê isto para decidir o fluxo. */
export async function gravarRascunho(livro: string, capitulo: string, rodada: number, texto: string): Promise<string> {
  const relativo = join('rascunhos', capitulo, `rodada-${String(rodada).padStart(2, '0')}.md`)
  await gravarAtomico(livro, relativo, texto)
  return relativo
}

/** Cálculo da Camada Zero separado do rascunho entregue pelo escritor. */
export async function gravarCamadaZero(livro: string, capitulo: string, numero: number, conteudo: string): Promise<string> {
  const relativo = join('rascunhos', capitulo, `camada-zero-${String(numero).padStart(2, '0')}.md`)
  await gravarAtomico(livro, relativo, conteudo)
  return relativo
}

/** Rascunho de uma reescrita limpa do capítulo (após esgotar as rodadas de revisão pontual). */
export async function gravarRascunhoReescrita(livro: string, capitulo: string, tentativa: number, texto: string): Promise<string> {
  const relativo = join('rascunhos', capitulo, `reescrita-${String(tentativa).padStart(2, '0')}.md`)
  await gravarAtomico(livro, relativo, texto)
  return relativo
}

/** Rascunho produzido pela etapa de intimidade; separado da rodada 00 do escritor. */
export async function gravarRascunhoIntimidade(livro: string, capitulo: string, texto: string, reescrita = 0): Promise<string> {
  const nome = reescrita > 0 ? `reescrita-${String(reescrita).padStart(2, '0')}-intimidade.md` : 'intimidade.md'
  const relativo = join('rascunhos', capitulo, nome)
  await gravarAtomico(livro, relativo, texto)
  return relativo
}

export async function gravarParecer(livro: string, capitulo: string, rodada: number, parecer: unknown): Promise<string> {
  const relativo = join('pareceres', capitulo, `rodada-${String(rodada).padStart(2, '0')}.json`)
  await gravarAtomico(livro, relativo, `${JSON.stringify(parecer, null, 2)}\n`)
  return relativo
}

/**
 * Parecer do revisor de ato (ou do livro): quem o grava é o motor, e não o revisor, que só lê. Vai para `pareceres/atos/<ato>.md`
 * (e também `pareceres/atos/<ato>-v<volta>.md` quando `volta > 1`) e é comitado no git do livro.
 * Repetível: com o mesmo conteúdo não cria commit e devolve o do `HEAD`.
 */
export async function gravarParecerDeAto(
  livro: string,
  ato: string,
  texto: string,
  descricao: string,
  opcoes: { volta?: number; segundoLeitor?: boolean } = {},
): Promise<{ arquivo: string; commit: string }> {
  if (!identificador.test(ato)) throw new Error(`Identificador de ato inválido: ${ato}`)
  const conteudo = texto.endsWith('\n') ? texto : `${texto}\n`
  // O parecer do segundo leitor (agy) fica ao lado do do revisor, em `<ato>-segundo-leitor.md`, sem histórico de voltas.
  const arquivo = posix.join('pareceres', 'atos', `${ato}${opcoes.segundoLeitor ? '-segundo-leitor' : ''}.md`)
  await gravarAtomico(livro, arquivo, conteudo)
  const arquivos = [arquivo]
  if (opcoes.volta && opcoes.volta > 1) {
    const historico = posix.join('pareceres', 'atos', `${ato}-v${opcoes.volta}.md`)
    await gravarAtomico(livro, historico, conteudo)
    arquivos.push(historico)
  }
  await git(livro, ['add', '--', ...arquivos])
  const pendente = await git(livro, ['status', '--porcelain', '--', ...arquivos])
  if (pendente) await git(livro, ['commit', '-q', '-m', `Parecer do ${opcoes.segundoLeitor ? 'segundo leitor' : 'revisor'} de ato: ${descricao}`, '--', ...arquivos])
  return { arquivo, commit: await git(livro, ['rev-parse', 'HEAD']) }
}

/** Onde fica a marca de ato revisado (`marcarAtoRevisado`). */
export const marcaDeAtoRevisado = (ato: string) => posix.join('pareceres', 'atos', `${ato}-revisado.json`)

/**
 * Marca o ato como revisado: o parecer foi lido, os erros foram aplicados e nada ficou pendente. É a marca que a esteira do
 * livro confere ao recomeçar; o parecer em `pareceres/atos/<ato>.md` sozinho não basta, porque é gravado antes de aplicar
 * as correções e fica também quando a aplicação para no autor (achado 6 da auditoria contra o Bun, 06/12/2026).
 * Repetível: com o mesmo conteúdo não cria commit.
 */
export async function marcarAtoRevisado(
  livro: string,
  ato: string,
  dados: { voltas: number; parecer?: string; capitulosCorrigidos: string[] },
): Promise<void> {
  if (!identificador.test(ato)) throw new Error(`Identificador de ato inválido: ${ato}`)
  const arquivo = marcaDeAtoRevisado(ato)
  await gravarAtomico(livro, arquivo, `${JSON.stringify({ ato, ...dados }, null, 2)}\n`)
  await git(livro, ['add', '--', arquivo])
  const pendente = await git(livro, ['status', '--porcelain', '--', arquivo])
  if (pendente) await git(livro, ['commit', '-q', '-m', `Ato ${ato} revisado e corrigido`, '--', arquivo])
}

/** Parecer da auditoria ao aplicar correções de um parecer de ato em um capítulo específico. */
export async function gravarParecerAplicacaoAto(
  livro: string,
  ato: string,
  capitulo: string,
  volta: number | string,
  parecer: unknown,
): Promise<string> {
  if (!identificador.test(ato)) throw new Error(`Identificador de ato inválido: ${ato}`)
  if (!identificador.test(capitulo)) throw new Error(`Identificador de capítulo inválido: ${capitulo}`)
  const relativo = posix.join('pareceres', 'atos', `${ato}-aplicacao`, `${capitulo}-v${volta}.json`)
  await gravarAtomico(livro, relativo, `${JSON.stringify(parecer, null, 2)}\n`)
  return relativo
}

/** A pasta do livro é a raiz de um repositório git (e não uma subpasta de outro): é nele que o `promover` faz o commit. */
export async function ehRepositorioGit(livro: string): Promise<boolean> {
  try {
    const raiz = await git(livro, ['rev-parse', '--show-toplevel'])
    return (await realpath(raiz)) === (await realpath(pastaDoLivro(livro)))
  } catch {
    return false
  }
}

/**
 * O texto do capítulo como foi aceito: o arquivo no commit "Aceita o capítulo <id>:" mais recente. Sem esse commit (livro
 * sem git, capítulo aceito por fora), `undefined`. O fechamento compara com ele o que as revisões de ato mudaram.
 */
export async function textoNoAceite(livro: string, capitulo: string, outputPath: string): Promise<string | undefined> {
  try {
    const hash = await git(livro, ['log', '-1', '--format=%H', '-F', `--grep=Aceita o capítulo ${capitulo}:`])
    if (!hash) return undefined
    return await git(livro, ['show', `${hash}:${outputPath}`])
  } catch {
    return undefined
  }
}

async function git(livro: string, args: string[]): Promise<string> {
  const { stdout } = await executar(
    'git',
    // Hooks e monitor de arquivos do repositório do livro ficam desligados: o livro é dado de fora, e um hook nele
    // (pre-commit, por exemplo) rodaria código dele com o usuário do serviço.
    ['-c', 'core.hooksPath=/dev/null', '-c', 'core.fsmonitor=false', '-c', 'user.name=plot-motor', '-c', 'user.email=plot-motor@localhost', ...args],
    { cwd: pastaDoLivro(livro) },
  )
  return stdout.trim()
}

async function gravarEComitarCapitulo(
  livro: string,
  capitulo: string,
  texto: string,
  continuidade: DeltaDeContinuidade,
  arquivosDaRun: string[],
  mensagemCommit: string,
  registradoPor?: CapituloAceito['registradoPor'],
): Promise<{ commit: string; arquivo: string }> {
  const { capitulo: cap } = await lerDefinicao(livro, capitulo)
  const entrada: CapituloAceito = {
    chapterId: capitulo,
    order: cap.order,
    continuity: continuidadeSchema.parse(continuidade),
    ...(registradoPor ? { registradoPor } : {}),
  }
  const outras = (await lerContinuidade(livro)).filter((c) => c.chapterId !== capitulo)
  const novos: CapituloAceito[] = [...outras, entrada]
  // Confere o acúmulo sobre todo o livro aceito (critério de `lerAceitos`): um ajuste retroativo que quebre
  // a continuidade de capítulo posterior lança erro antes de gravar qualquer arquivo no disco.
  acumularContinuidade([...(await lerContinuidadeDosAceitos(livro, await lerAceitos(livro))).filter((c) => c.chapterId !== capitulo), entrada])
  await gravarAtomico(livro, cap.outputPath, texto.endsWith('\n') ? texto : `${texto}\n`)
  const ordenados = [...novos].sort((a, b) => a.order - b.order)
  await gravarAtomico(livro, ARQUIVO_DE_CONTINUIDADE, `${JSON.stringify({ versao: 1, capitulos: ordenados }, null, 2)}\n`)
  // Só o que esta run gravou: rascunhos e pareceres de runs descartadas do mesmo capítulo ficam fora do commit.
  const caminhos = [cap.outputPath, ARQUIVO_DE_CONTINUIDADE, ...arquivosDaRun]
  const existentes: string[] = []
  for (const caminho of caminhos) if (await existe(livro, caminho)) existentes.push(caminho)
  await git(livro, ['add', '--', ...existentes])
  const pendente = await git(livro, ['status', '--porcelain', '--', ...existentes])
  if (pendente) await git(livro, ['commit', '-q', '-m', mensagemCommit, '--', ...existentes])
  return { commit: await git(livro, ['rev-parse', 'HEAD']), arquivo: cap.outputPath }
}

export async function gravarEComitarArquivos(
  livro: string,
  arquivos: ReadonlyArray<{ caminho: string; conteudo: string }>,
  mensagemCommit: string,
): Promise<{ commit: string }> {
  if (!arquivos.length) return { commit: await git(livro, ['rev-parse', 'HEAD']) }
  for (const a of arquivos) {
    await gravarAtomico(livro, a.caminho, a.conteudo)
  }
  const caminhos = arquivos.map((a) => a.caminho)
  await git(livro, ['add', '--', ...caminhos])
  const pendente = await git(livro, ['status', '--porcelain', '--', ...caminhos])
  if (pendente) await git(livro, ['commit', '-q', '-m', mensagemCommit, '--', ...caminhos])
  return { commit: await git(livro, ['rev-parse', 'HEAD']) }
}

/**
 * Grava o manuscrito e o delta de continuidade do capítulo e faz o commit no git do livro, com os rascunhos e
 * pareceres que a run aceita gravou (`arquivosDaRun`, caminhos relativos ao livro). Repetível: o delta do capítulo substitui o anterior no `continuidade.json`, e, se nada mudou, não
 * cria commit e devolve o do `HEAD`. O delta é gravado na forma do schema (mesma ordem de campos) e o acúmulo é conferido antes de gravar qualquer arquivo.
 */
export async function promover(
  livro: string,
  capitulo: string,
  texto: string,
  continuidade: DeltaDeContinuidade,
  arquivosDaRun: string[],
  registradoPor?: CapituloAceito['registradoPor'],
): Promise<{ commit: string; arquivo: string }> {
  const { capitulo: cap } = await lerDefinicao(livro, capitulo)
  return gravarEComitarCapitulo(livro, capitulo, texto, continuidade, arquivosDaRun, `Aceita o capítulo ${capitulo}: ${cap.title}`, registradoPor)
}

/**
 * Grava e comita a correção aplicada a partir de uma revisão de ato/livro, conferindo antes que o novo delta
 * preserva a continuidade global acumulada de todo o livro aceito.
 */
export async function promoverCorrecaoDeAto(
  livro: string,
  ato: string,
  capitulo: string,
  texto: string,
  continuidade: DeltaDeContinuidade,
  arquivosDaRun: string[],
  registradoPor?: CapituloAceito['registradoPor'],
): Promise<{ commit: string; arquivo: string }> {
  const { capitulo: cap } = await lerDefinicao(livro, capitulo)
  const alvo = ato === 'livro' ? 'livro inteiro' : `ato ${ato}`
  return gravarEComitarCapitulo(
    livro,
    capitulo,
    texto,
    continuidade,
    arquivosDaRun,
    `Aplica revisão de ${alvo} no capítulo ${capitulo}: ${cap.title}`,
    registradoPor,
  )
}
