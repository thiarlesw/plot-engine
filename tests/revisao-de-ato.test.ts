// Revisão de ato (unitários): atos no livro.json, revisoesPendentes e conferência do parecer de ato.
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { gerarRespostaDoPapel } from '../src/livro/chamada'
import { capitulosDoAto, lerLivro, revisoesPendentes, settingsRevisorDeAto } from '../src/livro/livro'
import { conferirDimensoes, conferirParecerDeAto, pedidoRevisorDeAto, trechosDoParecer } from '../src/livro/parecer-de-ato'
import { criarLivro, LIVRO } from './helpers/livro'
import { pastaTemp } from './helpers/tmp'

const ATOS = [{ id: 'ato1', titulo: 'Chegada', ultimoCapitulo: 'P01' }, { id: 'ato2', ultimoCapitulo: 'P02' }]

afterEach(() => {
  delete process.env.PLOT_LIVROS_DIR
  delete process.env.PLOT_DADOS_DIR
})

async function preparar(opcoes: { atos?: unknown[] } = { atos: ATOS }) {
  const raiz = await pastaTemp('ato')
  const livro = await criarLivro(join(raiz, 'livros'), opcoes)
  process.env.PLOT_LIVROS_DIR = join(raiz, 'livros')
  process.env.PLOT_DADOS_DIR = join(raiz, 'dados')
  return { raiz, livro }
}

describe('atos no livro.json', () => {
  it('sem `atos` o livro continua válido e só há a revisão do livro inteiro', async () => {
    const { raiz } = await preparar({})
    expect((await lerLivro(LIVRO)).atos).toEqual([])
    expect((await capitulosDoAto(LIVRO, 'livro')).capitulos.map((c) => c.id)).toEqual(['P01', 'P02'])
    await expect(capitulosDoAto(LIVRO, 'ato1')).rejects.toThrow(/não existe/)
    expect(raiz).toBeTruthy()
  })

  it('cada ato vai do capítulo seguinte ao ato anterior até o seu último capítulo', async () => {
    await preparar()
    expect((await capitulosDoAto(LIVRO, 'ato1')).capitulos.map((c) => c.id)).toEqual(['P01'])
    expect((await capitulosDoAto(LIVRO, 'ato2')).capitulos.map((c) => c.id)).toEqual(['P02'])
    expect((await capitulosDoAto(LIVRO, 'ato1')).titulo).toBe('Chegada')
  })

  it.each([
    ['ultimoCapitulo inexistente', [{ id: 'a', ultimoCapitulo: 'P99' }], /não é um capítulo do livro/],
    ['fora de ordem', [{ id: 'a', ultimoCapitulo: 'P02' }, { id: 'b', ultimoCapitulo: 'P01' }], /ordem crescente/],
    ['mesmo último capítulo', [{ id: 'a', ultimoCapitulo: 'P01' }, { id: 'b', ultimoCapitulo: 'P01' }], /ordem crescente/],
    ['id repetido', [{ id: 'a', ultimoCapitulo: 'P01' }, { id: 'a', ultimoCapitulo: 'P02' }], /id se repete/],
    ['id inválido', [{ id: '../x', ultimoCapitulo: 'P01' }], /Invalid|invalid|string/i],
    ['id reservado', [{ id: 'livro', ultimoCapitulo: 'P01' }], /reservado/],
  ])('recusa ato com %s', async (_nome, atos, erro) => {
    await preparar({ atos })
    await expect(lerLivro(LIVRO)).rejects.toThrow(erro)
  })

  it('revisoesPendentes: o ato que o capítulo fecha e o livro, se for o último; as duas coisas juntas vêm juntas', async () => {
    await preparar()
    expect(await revisoesPendentes(LIVRO, 'P01')).toEqual(['ato1'])
    expect(await revisoesPendentes(LIVRO, 'P02')).toEqual(['ato2', 'livro'])
  })
})

describe('conferência do parecer de ato', () => {
  const capitulos = ['Remi chegou à doca nove. “Não vá”, disse Lior — e riu.\n\nOutro parágrafo com *ênfase* aqui.']
  const parecer = (trecho: string) => `## Micro\n\n- **Capítulo:** P01\n- **Trecho:** ${trecho}\n- **Problema:** x\n`

  it('aceita o trecho literal, com aspas curvas, travessão e marcas de ênfase tolerados', () => {
    expect(conferirParecerDeAto(parecer('"Remi chegou à doca nove"'), capitulos)).toEqual({ erros: [], citados: 1, conferidos: 1 })
    expect(conferirParecerDeAto(parecer('"“Não vá”, disse Lior - e riu"'), capitulos).erros).toEqual([])
    expect(conferirParecerDeAto(parecer('"com ênfase aqui"'), capitulos).erros).toEqual([])
  })
  it('o corte "…" pede cada parte', () => {
    expect(conferirParecerDeAto(parecer('"Remi chegou … e riu"'), capitulos).erros).toEqual([])
    expect(conferirParecerDeAto(parecer('"Remi chegou … e chorou"'), capitulos).erros).toHaveLength(1)
  })
  it('recusa trecho inventado, linha sem aspas e parecer sem nenhum trecho', () => {
    const r = conferirParecerDeAto(parecer('"Remi nunca chegou"'), capitulos)
    expect(r).toMatchObject({ citados: 1, conferidos: 0 })
    expect(r.erros[0]).toContain('Remi nunca chegou')
    expect(conferirParecerDeAto(parecer('sem aspas'), capitulos).erros.join(' ')).toContain('sem o trecho entre aspas')
    expect(conferirParecerDeAto('## Veredito\n\nbom', capitulos).erros.join(' ')).toContain('não cita nenhum trecho')
    expect(conferirParecerDeAto('  ', capitulos).erros).toEqual(['O parecer veio vazio.'])
  })
  it('lê a linha Trecho com marcadores diferentes', () => {
    expect(trechosDoParecer('- **Trecho:** "a"\n* Trecho: «b»\nTrecho: “c d”\n  - trecho: "e"').trechos).toEqual(['a', 'b', 'c d', 'e'])
  })
  it('o pedido lista os caminhos e não carrega texto de livro', () => {
    const pedido = pedidoRevisorDeAto({ livro: 'l', ato: 'ato1', titulo: 'T', capitulos: [{ caminho: 'manuscrito/P01.md', descricao: 'capítulo P01' }], referencias: [{ caminho: 'CANON.md', descricao: 'cânone' }] })
    expect(pedido).toContain('- manuscrito/P01.md: capítulo P01')
    expect(pedido).toContain('- CANON.md: cânone')
    expect(pedido).toContain('o ato "ato1" (T) do livro "l"')
  })
})

// Achado 6 da auditoria contra o Bun (06/12/2026): o motor ignorava a seção `## Dimensões` que o papel pede.
describe('dimensões do parecer de ato (Bun, politica.js:2888-2936)', () => {
  const dim = (nome: string, corpo: string) => `### ${nome}\n${corpo}\n`
  const todas = (sobrescrever: Record<string, string> = {}) =>
    ['## Veredito', 'ok', '', '## Dimensões', '', ...['creative_quality', 'emergent_potential', 'structure', 'character', 'relationship', 'voice', 'texture'].map((n) => dim(n, sobrescrever[n] ?? 'realized. Sustentada.\n**Trecho:** "Remi chegou"')), '## Micro', '', 'Nenhum achado.'].join('\n')

  it('aceita as sete dimensões com julgamento, justificativa e trecho', () => {
    expect(conferirDimensoes(todas()).erros).toEqual([])
    expect(conferirDimensoes(todas({ structure: 'not_applicable. O recorte é um capítulo só.' })).erros).toEqual([])
  })

  it('recusa parecer sem a seção, dimensão faltando, julgamento inválido, voice ou texture não aplicável e julgamento sem trecho', () => {
    expect(conferirDimensoes('## Micro\n\nNenhum achado.').erros.join(' ')).toMatch(/## Dimensões/)
    expect(conferirDimensoes(todas().replace('### texture', '### outra')).erros.join(' ')).toMatch(/Falta a dimensão texture/)
    expect(conferirDimensoes(todas({ character: 'bom. Sustentada.' })).erros.join(' ')).toMatch(/character sem julgamento/)
    expect(conferirDimensoes(todas({ voice: 'not_applicable. Não se aplica.' })).erros.join(' ')).toMatch(/voice não admite not_applicable/)
    expect(conferirDimensoes(todas({ relationship: 'underdeveloped. Fraca.' })).erros.join(' ')).toMatch(/relationship \(underdeveloped\) sem linha/)
    expect(conferirDimensoes(todas({ structure: 'realized\n**Trecho:** "Remi chegou"' })).erros.join(' ')).toMatch(/structure sem justificativa/)
  })

  // Segunda auditoria contra o Bun, achado 2b: o julgamento era procurado no bloco inteiro, e "realized" na justificativa
  // virava o julgamento de uma dimensão underdeveloped.
  it('lê o julgamento da linha **Julgamento:**, não da justificativa', () => {
    const corpo = '**Julgamento:** underdeveloped\n**Justificativa:** a cena não é realized no papel: o plano pede o confronto.\n**Trecho:** "Remi chegou"'
    const { erros, dimensoes } = conferirDimensoes(todas({ relationship: corpo }))
    expect(erros).toEqual([])
    expect(dimensoes.find((d) => d.nome === 'relationship')?.julgamento).toBe('underdeveloped')
    // Sem rótulo, vale o primeiro julgamento do bloco, que o papel pede antes da justificativa.
    const semRotulo = conferirDimensoes(todas({ voice: 'underdeveloped. Nada aqui está realized.\n**Trecho:** "Remi chegou"' }))
    expect(semRotulo.dimensoes.find((d) => d.nome === 'voice')?.julgamento).toBe('underdeveloped')
  })
})

describe('revisor de ato em Opus pelo claude (09/12/2026)', () => {
  it('o pedido leva o idioma do livro quando o preparo o traz, e não leva sem ele', () => {
    const base = { livro: 'l', ato: 'ato1', capitulos: [{ caminho: 'manuscrito/P01.md', descricao: 'capítulo P01' }], referencias: [] }
    expect(pedidoRevisorDeAto({ ...base, idioma: 'en-US' })).toContain('Idioma do livro: en-US. Escreva o parecer nesse idioma.')
    expect(pedidoRevisorDeAto(base)).not.toContain('Idioma do livro')
  })

  it('a cerca só lê: Write, Edit e Bash negados, leitura negada em .git, rascunhos e pareceres', async () => {
    const raiz = await pastaTemp('cerca-revisor-')
    const { mkdir } = await import('node:fs/promises')
    await mkdir(join(raiz, 'descartados-1'))
    const cerca = JSON.parse(await settingsRevisorDeAto(raiz))
    expect(cerca.permissions.allow).toEqual(['Read(**)', 'Grep(**)', 'Glob(**)'])
    for (const regra of ['Write', 'Edit', 'Bash', `Write(//${raiz}/**)`, `Edit(//${raiz}/**)`, `Read(//${raiz}/.git/**)`, `Read(//${raiz}/pareceres/**)`, `Read(//${raiz}/rascunhos/**)`, `Read(//${raiz}/descartados-1/**)`]) {
      expect(cerca.permissions.deny).toContain(regra)
    }
  })

  it('sem a pasta do livro como cwd a chamada falha antes de abrir a CLI (mesmo contrato do agy)', async () => {
    await expect(gerarRespostaDoPapel('revisor-de-ato', 'x')).rejects.toThrow(/pasta do livro como pasta de trabalho/)
  })
})
