// Memória da história: busca de texto (FTS5) por parágrafo, numa tabela do mesmo banco libSQL do motor (banco.ts).
// O índice é derivado: reconstrói-se a partir dos capítulos aceitos que estão nos arquivos do livro (`sincronizar`), e
// apagar as tabelas `plot_memoria*` não perde nada.
//
// A consulta (nomes AND termos, sem stopwords) é montada em consulta.ts; aqui ficam o índice, a busca e a contagem de
// documentos por termo (`fts5vocab`), que ecos.ts usa para pôr os termos mais raros primeiro.
//
// O FTS5 roda direto sobre o cliente `@libsql/client` instalado (tabelas `plot_*` em banco.ts).
import type { Client } from '@libsql/client'
import { createHash } from 'node:crypto'

const TABELA = 'plot_memoria'
const TABELA_DE_CAPITULOS = 'plot_memoria_capitulos'
const TABELA_DE_VOCABULARIO = 'plot_memoria_vocab'

export type CapituloParaIndexar = { capitulo: string; ordem: number; texto: string }
export type Eco = { capitulo: string; ordem: number; paragrafo: number; texto: string }

/**
 * Parágrafos de prosa: blocos separados por linha em branco, sem as linhas de título (`#`) nem as de divisor. Numerados de 1.
 * O título sai linha a linha, e não o bloco inteiro: o plano real abre a seção com `### Capítulo 02 (P02)` e segue em lista
 * sem linha em branco, e o bloco inteiro sumia (achado 2 da auditoria contra o Bun, 06/12/2026).
 */
export function paragrafosDe(texto: string): string[] {
  return texto
    .replace(/\r\n?/g, '\n')
    .split(/\n[ \t]*\n/u)
    .map((bloco) =>
      bloco
        .split('\n')
        .filter((linha) => !/^\s*#{1,6}\s/.test(linha) && !/^\s*(?:[-*_]\s*){3,}$/.test(linha))
        .join('\n')
        .trim(),
    )
    .filter(Boolean)
}

/** Entra no hash de cada capítulo: muda quando muda a forma de partir o texto, para o índice antigo ser refeito. */
const VERSAO_DA_INDEXACAO = 'paragrafos-v2'

async function criarTabelas(banco: Client): Promise<void> {
  await banco.batch(
    [
      `CREATE VIRTUAL TABLE IF NOT EXISTS ${TABELA} USING fts5(texto, livro UNINDEXED, capitulo UNINDEXED, ordem UNINDEXED, paragrafo UNINDEXED, tokenize = 'unicode61 remove_diacritics 2')`,
      // fts5vocab em modo 'row': uma linha por termo do índice, com `doc` = em quantos parágrafos ele aparece.
      `CREATE VIRTUAL TABLE IF NOT EXISTS ${TABELA_DE_VOCABULARIO} USING fts5vocab(${TABELA}, 'row')`,
      `CREATE TABLE IF NOT EXISTS ${TABELA_DE_CAPITULOS} (livro TEXT NOT NULL, capitulo TEXT NOT NULL, hash TEXT NOT NULL, PRIMARY KEY (livro, capitulo))`,
    ],
    'write',
  )
}

/**
 * O hash guardado só vale se os parágrafos do capítulo estão no índice: apagar `plot_memoria` e deixar
 * `plot_memoria_capitulos` faria o capítulo parecer em dia e nunca voltar. Capítulo sem parágrafo de prosa não tem o
 * que indexar, e o hash basta.
 */
async function temParagrafos(banco: Client, livro: string, capitulo: string, texto: string): Promise<boolean> {
  if (!paragrafosDe(texto).length) return true
  const r = await banco.execute({ sql: `SELECT count(*) AS n FROM ${TABELA} WHERE livro = ? AND capitulo = ?`, args: [livro, capitulo] })
  return Number(r.rows[0]?.n) > 0
}

/**
 * Deixa no índice, para o livro, exatamente o texto atual dos capítulos dados. Um capítulo cujo texto não mudou
 * (hash igual e parágrafos presentes) não é tocado; um que mudou, ou que falta, é reindexado de uma vez (apaga e insere na mesma
 * transação). Devolve os capítulos reindexados.
 */
export async function sincronizar(banco: Client, livro: string, capitulos: CapituloParaIndexar[]): Promise<string[]> {
  await criarTabelas(banco)
  const feitos: string[] = []
  for (const cap of capitulos) {
    const hash = createHash('sha256').update(VERSAO_DA_INDEXACAO).update('\0').update(cap.texto).digest('hex')
    const atual = await banco.execute({ sql: `SELECT hash FROM ${TABELA_DE_CAPITULOS} WHERE livro = ? AND capitulo = ?`, args: [livro, cap.capitulo] })
    if (atual.rows[0]?.hash === hash && (await temParagrafos(banco, livro, cap.capitulo, cap.texto))) continue
    await banco.batch(
      [
        { sql: `DELETE FROM ${TABELA} WHERE livro = ? AND capitulo = ?`, args: [livro, cap.capitulo] },
        ...paragrafosDe(cap.texto).map((texto, i) => ({
          sql: `INSERT INTO ${TABELA} (texto, livro, capitulo, ordem, paragrafo) VALUES (?, ?, ?, ?, ?)`,
          args: [texto, livro, cap.capitulo, cap.ordem, i + 1],
        })),
        { sql: `INSERT OR REPLACE INTO ${TABELA_DE_CAPITULOS} (livro, capitulo, hash) VALUES (?, ?, ?)`, args: [livro, cap.capitulo, hash] },
      ],
      'write',
    )
    feitos.push(cap.capitulo)
  }
  return feitos
}

/** Parágrafos dos capítulos dados (e só deles) que mais combinam com a consulta, do melhor ao pior. */
export async function buscar(banco: Client, params: { livro: string; capitulos: string[]; consulta: string; limite: number }): Promise<Eco[]> {
  if (!params.capitulos.length) return []
  await criarTabelas(banco)
  const marcas = params.capitulos.map(() => '?').join(', ')
  const resultado = await banco.execute({
    sql: `SELECT texto, capitulo, ordem, paragrafo FROM ${TABELA} WHERE ${TABELA} MATCH ? AND livro = ? AND capitulo IN (${marcas}) ORDER BY bm25(${TABELA}), ordem DESC, paragrafo LIMIT ?`,
    args: [params.consulta, params.livro, ...params.capitulos, params.limite],
  })
  return resultado.rows.map((r) => ({ texto: String(r.texto), capitulo: String(r.capitulo), ordem: Number(r.ordem), paragrafo: Number(r.paragrafo) }))
}

/**
 * Em quantos parágrafos do índice cada termo aparece (0 se não aparece). Termos já sem acento e em minúsculas, como o
 * tokenizador do índice os guarda. A contagem é do índice todo (todos os livros e capítulos). Os ecos não a usam mais:
 * a raridade deles conta só os capítulos anteriores do livro (`frequenciaNosAceitos`, em ecos.ts).
 */
export async function paragrafosPorTermo(banco: Client, termos: string[]): Promise<Map<string, number>> {
  const contagem = new Map(termos.map((t) => [t, 0]))
  if (!termos.length) return contagem
  await criarTabelas(banco)
  const marcas = termos.map(() => '?').join(', ')
  const r = await banco.execute({ sql: `SELECT term, doc FROM ${TABELA_DE_VOCABULARIO} WHERE term IN (${marcas})`, args: termos })
  for (const linha of r.rows) contagem.set(String(linha.term), Number(linha.doc))
  return contagem
}
