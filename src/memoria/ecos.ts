// Ecos de capítulos anteriores no dossiê: para cada trecho do plano do capítulo, a consulta sai do texto do trecho e
// volta até `ECOS_POR_CENA` parágrafos de capítulos anteriores já aceitos, com capítulo e parágrafo.
// O trecho é a cena, quando o livro declara `sceneIds` e o plano tem um bloco por ID (`cenasDoPlano`); sem isso, é
// cada parágrafo do plano do capítulo (`blocosDoPlano`). O autor não usa marcador de cena nos livros reais.
// A busca é a do índice FTS5 no banco do motor (indice.ts), com consulta de personagem + termos (consulta.ts). A seção
// só existe se houver resultado.
import type { Client } from '@libsql/client'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { pastaDosLivros } from '../config'
import { chaveDoTrecho, consultaFts, entidadesDoCanon, palavrasDe, termosDaConsulta } from './consulta'
import { buscar, paragrafosDe, sincronizar, type CapituloParaIndexar, type Eco } from './indice'

/** Quantos trechos cada cena (ou cada bloco do plano) traz. Valor da tarefa da Fase 4. */
export const ECOS_POR_CENA = 3

export type CenaDoPlano = { id: string; texto: string }
/** Uma consulta de ecos: o título da seção no dossiê e o texto que vira a consulta FTS5. */
export type ConsultaDeEco = { titulo: string; texto: string }

const escapar = (id: string) => id.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/**
 * Texto de cada cena declarada: o bloco do plano (separado por linha em branco) que começa pelo id da cena,
 * com ou sem marcação (`**S01** · ...`, `S01: ...`). Cena sem bloco assim não tem texto e não gera consulta.
 */
export function cenasDoPlano(plano: string, sceneIds: string[]): CenaDoPlano[] {
  const blocos = plano.split(/\n[ \t]*\n/u).map((b) => b.trim())
  return sceneIds.flatMap((id) => {
    const inicio = new RegExp(`^[\\s*#>_-]*${escapar(id)}(?![A-Za-z0-9])[*_]*`)
    const meus = blocos.filter((b) => inicio.test(b)).map((b) => b.replace(inicio, ''))
    return meus.length ? [{ id, texto: meus.join('\n\n') }] : []
  })
}

/**
 * Blocos do plano do capítulo, para o livro sem cenas: cada parágrafo de prosa (blocos separados por linha em
 * branco, sem títulos nem divisores, como na indexação). Parágrafo e não seção, para cada eco responder a um trecho do
 * plano e não ao capítulo todo.
 */
export function blocosDoPlano(plano: string): ConsultaDeEco[] {
  return paragrafosDe(plano).map((texto, i) => ({ titulo: `Plano, trecho ${i + 1}`, texto }))
}

/** Quantos termos (os mais raros) entram na consulta de cada trecho. */
export const TERMOS_POR_CONSULTA = 24
/** Quantas palavras distintas da consulta (fora os nomes) o parágrafo precisa ter para valer como eco. */
export const TERMOS_MINIMOS = 2
/** Termo que aparece em mais que esta fração dos parágrafos aceitos é comum demais para identificar trecho. */
export const FRACAO_MAXIMA_DE_PARAGRAFOS = 0.05
/** Piso do limite acima, para o livro curto não ficar sem termo nenhum. */
export const PARAGRAFOS_MINIMOS_DO_LIMITE = 3
/** Quantos candidatos a busca traz antes do limiar e da exclusão dos parágrafos já usados. */
const CANDIDATOS = 60

const IDENTIFICADOR_DE_LIVRO = /^[A-Za-z0-9][A-Za-z0-9._-]*$/

/**
 * `CANON.md` e `language` do `livro.json` do livro, lidos da pasta de livros do motor (config.ts). Arquivo que falta ou
 * não se lê vale como vazio: o livro sem cânone legível fica sem ecos, em vez de derrubar o dossiê (o `conferirPlano`
 * já bloqueia a run que depende deles).
 */
async function canonEIdiomaDoLivro(livro: string): Promise<{ canon: string; idioma?: string }> {
  if (!IDENTIFICADOR_DE_LIVRO.test(livro)) return { canon: '' }
  const pasta = join(pastaDosLivros(), livro)
  const canon = await readFile(join(pasta, 'CANON.md'), 'utf-8').catch(() => '')
  const idioma = await readFile(join(pasta, 'livro.json'), 'utf-8')
    .then((t) => (JSON.parse(t) as { language?: unknown }).language)
    .then((l) => (typeof l === 'string' ? l : undefined))
    .catch(() => undefined)
  return { canon, idioma }
}

/**
 * Em quantos parágrafos dos capítulos anteriores aceitos cada palavra aparece, e quantos parágrafos eles têm. A raridade
 * conta só este livro e só antes deste capítulo: o `fts5vocab` do índice soma todos os livros e capítulos do banco, e um
 * termo raro aqui virava comum lá (achado 2 da auditoria contra o Bun, 06/12/2026). Mesmo corte de parágrafo e de palavra
 * do índice e do filtro dos achados (`paragrafosDe`, `palavrasDe`).
 */
export function frequenciaNosAceitos(aceitos: readonly CapituloParaIndexar[]): { total: number; docs: Map<string, number> } {
  const docs = new Map<string, number>()
  let total = 0
  for (const capitulo of aceitos) {
    for (const paragrafo of paragrafosDe(capitulo.texto)) {
      total++
      for (const palavra of new Set(palavrasDe(paragrafo))) docs.set(palavra, (docs.get(palavra) ?? 0) + 1)
    }
  }
  return { total, docs }
}

/**
 * Sincroniza o índice com os capítulos aceitos anteriores a este e monta a seção do dossiê, ou `undefined` se
 * nenhuma consulta achou eco. Um parágrafo aparece uma vez só: o que uma consulta já trouxe não volta na seguinte.
 *
 * A consulta de cada trecho é `(nomes) AND (termos)` (consulta.ts): o trecho precisa citar um personagem do `canon`
 * que esteja no índice, e o parágrafo precisa ter o personagem e ao menos `TERMOS_MINIMOS` termos do trecho, só termos que aparecem em até
 * `FRACAO_MAXIMA_DE_PARAGRAFOS` dos parágrafos aceitos (a entidade sozinha pega demais: Moss está em 28 dos 127
 * parágrafos do P01 do livro de ensaio). O `canon`
 * e o `idioma` vêm do `CANON.md` e do `livro.json` do livro, a menos que o chamador os passe. Sem nome no cânone não
 * há o que exigir e não há ecos. Os termos vão do mais raro ao mais comum (contados só nos capítulos anteriores do livro) antes do corte.
 */
export async function secaoDeEcos(
  banco: Client,
  params: { livro: string; aceitosAnteriores: CapituloParaIndexar[]; consultas: ConsultaDeEco[]; canon?: string; idioma?: string },
): Promise<string | undefined> {
  if (!params.aceitosAnteriores.length || !params.consultas.length) return undefined
  const { canon, idioma } = params.canon !== undefined ? { canon: params.canon, idioma: params.idioma } : await canonEIdiomaDoLivro(params.livro)
  const nomesDoCanon = entidadesDoCanon(canon)
  if (!nomesDoCanon.length) return undefined
  await sincronizar(banco, params.livro, params.aceitosAnteriores)
  const capitulos = params.aceitosAnteriores.map((c) => c.capitulo)
  const vistos = new Set<string>()
  const partes: string[] = []
  const { total, docs } = frequenciaNosAceitos(params.aceitosAnteriores)
  const limiteDeDocs = Math.max(PARAGRAFOS_MINIMOS_DO_LIMITE, Math.ceil(total * FRACAO_MAXIMA_DE_PARAGRAFOS))
  const consultados = new Set<string>()
  for (const item of params.consultas) {
    // O mesmo bloco do plano aparece em mais de um arquivo (MAPA e CENAS): consulta-se uma vez só.
    const chave = chaveDoTrecho(item.texto)
    if (consultados.has(chave)) continue
    consultados.add(chave)
    const { nomes, termos } = termosDaConsulta(item.texto, { nomes: nomesDoCanon, idioma })
    if (!nomes.length || !termos.length) continue
    const nomesNoIndice = nomes.filter((n) => n.every((p) => (docs.get(p) ?? 0) > 0))
    if (!nomesNoIndice.length) continue
    const raros = termos
      .filter((t) => (docs.get(t) ?? 0) > 0 && docs.get(t)! <= limiteDeDocs)
      .map((t, i) => ({ t, i }))
      .sort((a, b) => docs.get(a.t)! - docs.get(b.t)! || a.i - b.i)
      .slice(0, TERMOS_POR_CONSULTA)
      .map((x) => x.t)
    // Menos de dois termos raros não bastam para sustentar um eco: a entidade sozinha pega demais.
    if (raros.length < TERMOS_MINIMOS) continue
    const consulta = consultaFts(nomesNoIndice, raros)
    if (!consulta) continue
    const achados = (await buscar(banco, { livro: params.livro, capitulos, consulta, limite: CANDIDATOS + vistos.size }))
      .filter((e: Eco) => !vistos.has(`${e.capitulo}#${e.paragrafo}`))
      .filter((e: Eco) => {
        const presentes = new Set(palavrasDe(e.texto))
        return raros.filter((t) => presentes.has(t)).length >= TERMOS_MINIMOS
      })
      .slice(0, ECOS_POR_CENA)
    if (!achados.length) continue
    for (const e of achados) vistos.add(`${e.capitulo}#${e.paragrafo}`)
    partes.push(`## ${item.titulo}\n\n${achados.map((e) => `- Capítulo ${e.capitulo}, parágrafo ${e.paragrafo}: ${e.texto.replace(/\s*\n\s*/g, ' ')}`).join('\n')}`)
  }
  return partes.length ? `# Ecos de capítulos anteriores\n\n${partes.join('\n\n')}` : undefined
}

/** Quantos parágrafos de outros capítulos cada trecho a corrigir traz. */
export const FATOS_POR_TRECHO = 3

/**
 * O que outros capítulos aceitos já escreveram sobre o trecho que uma correção vai mudar (revisão de ato). Diferente dos
 * ecos do plano, a consulta não exige nome de personagem: o fato que a correção pode contradizer costuma estar num
 * parágrafo narrado em primeira pessoa, sem o nome do narrador (o objeto que o narrador guardou num lugar num
 * capítulo e que a correção muda de lugar no seguinte). Vale a raridade das palavras do trecho nos outros capítulos, e
 * o parágrafo precisa ter ao menos `TERMOS_MINIMOS` delas. Os outros capítulos incluem os de depois: uma correção também
 * pode contradizer o que vem adiante.
 */
export async function secaoDeFatosDosTrechos(
  banco: Client,
  params: { livro: string; outros: CapituloParaIndexar[]; trechos: ConsultaDeEco[]; idioma?: string },
): Promise<string | undefined> {
  if (!params.outros.length || !params.trechos.length) return undefined
  const idioma = params.idioma ?? (await canonEIdiomaDoLivro(params.livro)).idioma
  await sincronizar(banco, params.livro, params.outros)
  const capitulos = params.outros.map((c) => c.capitulo)
  const { total, docs } = frequenciaNosAceitos(params.outros)
  const limiteDeDocs = Math.max(PARAGRAFOS_MINIMOS_DO_LIMITE, Math.ceil(total * FRACAO_MAXIMA_DE_PARAGRAFOS))
  const vistos = new Set<string>()
  const consultados = new Set<string>()
  const partes: string[] = []
  for (const item of params.trechos) {
    const chave = chaveDoTrecho(item.texto)
    if (consultados.has(chave)) continue
    consultados.add(chave)
    const { termos } = termosDaConsulta(item.texto, { nomes: [], idioma })
    const raros = termos
      .filter((t) => (docs.get(t) ?? 0) > 0 && docs.get(t)! <= limiteDeDocs)
      .map((t, i) => ({ t, i }))
      .sort((a, b) => docs.get(a.t)! - docs.get(b.t)! || a.i - b.i)
      .slice(0, TERMOS_POR_CONSULTA)
      .map((x) => x.t)
    if (raros.length < TERMOS_MINIMOS) continue
    const consulta = raros.map((t) => `"${t}"`).join(' OR ')
    const comuns = (e: Eco) => {
      const presentes = new Set(palavrasDe(e.texto))
      return raros.filter((t) => presentes.has(t)).length
    }
    const achados = (await buscar(banco, { livro: params.livro, capitulos, consulta, limite: CANDIDATOS + vistos.size }))
      .filter((e) => !vistos.has(`${e.capitulo}#${e.paragrafo}`))
      .map((e) => ({ e, n: comuns(e) }))
      .filter((x) => x.n >= TERMOS_MINIMOS)
      // Mais palavras raras em comum primeiro; o bm25 da busca desempata (sort é estável).
      .sort((a, b) => b.n - a.n)
      .slice(0, FATOS_POR_TRECHO)
      .map((x) => x.e)
    if (!achados.length) continue
    for (const e of achados) vistos.add(`${e.capitulo}#${e.paragrafo}`)
    partes.push(`## ${item.titulo}\n\n${achados.map((e) => `- Capítulo ${e.capitulo}, parágrafo ${e.paragrafo}: ${e.texto.replace(/\s*\n\s*/g, ' ')}`).join('\n')}`)
  }
  return partes.length ? `${TITULO_FATOS_DOS_TRECHOS}\n\n${TEXTO_FATOS_DOS_TRECHOS}\n\n${partes.join('\n\n')}` : undefined
}

export const TITULO_FATOS_DOS_TRECHOS = '# O que outros capítulos já escreveram sobre os trechos a corrigir'
const TEXTO_FATOS_DOS_TRECHOS =
  'Parágrafos de outros capítulos aceitos que falam do mesmo objeto, lugar ou gesto de cada trecho que esta revisão vai mexer. ' +
  'A correção não pode contradizê-los: o objeto fica onde outro capítulo o pôs, o gesto é o que outro capítulo contou. ' +
  'Se a sugestão do parecer só se cumpre inventando um fato que diverge daqui, corte o detalhe em vez de trocá-lo por outro.'
