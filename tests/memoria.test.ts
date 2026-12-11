// Memória da história (FTS5 no SQLite do motor) e ecos no dossiê. Sem modelo.
import { createClient } from '@libsql/client'
import { cp, mkdir, readFile, writeFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { chaveDoTrecho, consultaFts, entidadesDoCanon, limparPlano, termosDaConsulta } from '../src/memoria/consulta'
import { blocosDoPlano, cenasDoPlano, ECOS_POR_CENA, secaoDeEcos, TERMOS_POR_CONSULTA } from '../src/memoria/ecos'
import { buscar, paragrafosDe, paragrafosPorTermo, sincronizar } from '../src/memoria/indice'
import { stopwordsDe } from '../src/memoria/stopwords'
import { conferirPlano } from '../src/livro/conferencia'
import { montarDossie } from '../src/livro/livro'
import { criarLivro, LIVRO } from './helpers/livro'
import { pastaTemp } from './helpers/tmp'

afterEach(() => {
  delete process.env.PLOT_LIVROS_DIR
  delete process.env.PLOT_DADOS_DIR
})

// Livro de ensaio externo opcional (fora do repo): os casos que o leem são pulados sem ele.
const ENSAIO = process.env.PLOT_ENSAIO_DIR ?? ''
const novoBanco = () => createClient({ url: ':memory:' })
const cap = (capitulo: string, ordem: number, texto: string) => ({ capitulo, ordem, texto })

describe('índice FTS5', () => {
  it('indexa por parágrafo, sem títulos, e acha com e sem acento nos dois sentidos', async () => {
    const banco = novoBanco()
    await sincronizar(banco, 'L', [cap('P01', 1, '# Título\n\nA ação começou na doca.\n\nO capitão chegou cedo.\n\n---\n\nNada de mais.')])
    expect(paragrafosDe('# T\n\nA\n\n---\n\nB')).toEqual(['A', 'B'])
    const achar = (consulta: string) => buscar(banco, { livro: 'L', capitulos: ['P01'], consulta, limite: 5 })
    expect(await achar('"acao"')).toEqual([{ capitulo: 'P01', ordem: 1, paragrafo: 1, texto: 'A ação começou na doca.' }])
    expect(await achar('"ação"')).toHaveLength(1)
    expect((await achar('"capitao"'))[0]).toMatchObject({ paragrafo: 2 })
    expect(await achar('"inexistente"')).toEqual([])
  })

  it('só devolve os capítulos pedidos, de um livro só', async () => {
    const banco = novoBanco()
    await sincronizar(banco, 'L', [cap('P01', 1, 'O farol acendeu.'), cap('P02', 2, 'O farol apagou.'), cap('P03', 3, 'O farol quebrou.')])
    await sincronizar(banco, 'OUTRO', [cap('P01', 1, 'O farol de outro livro.')])
    const r = await buscar(banco, { livro: 'L', capitulos: ['P01', 'P02'], consulta: '"farol"', limite: 10 })
    expect(r.map((e) => e.capitulo).sort()).toEqual(['P01', 'P02'])
  })

  it('é derivado: sincronizar não repete trabalho, acompanha mudança e se refaz depois de apagado', async () => {
    const banco = novoBanco()
    const um = [cap('P01', 1, 'Primeiro parágrafo da lanterna.')]
    expect(await sincronizar(banco, 'L', um)).toEqual(['P01'])
    expect(await sincronizar(banco, 'L', um)).toEqual([])
    expect(await sincronizar(banco, 'L', [cap('P01', 1, 'Agora fala do sino.\n\nE da corda.')])).toEqual(['P01'])
    const consulta = (c: string) => buscar(banco, { livro: 'L', capitulos: ['P01'], consulta: c, limite: 5 })
    expect(await consulta('"lanterna"')).toEqual([])
    expect(await consulta('"corda"')).toHaveLength(1)
    await banco.batch(['DROP TABLE plot_memoria', 'DROP TABLE plot_memoria_capitulos'], 'write')
    expect(await sincronizar(banco, 'L', [cap('P01', 1, 'Agora fala do sino.\n\nE da corda.')])).toEqual(['P01'])
    expect(await consulta('"corda"')).toHaveLength(1)
  })

  it('paragrafosPorTermo conta em quantos parágrafos cada termo aparece, sem acento, e sobrevive ao índice apagado e refeito', async () => {
    const banco = novoBanco()
    await sincronizar(banco, 'L', [cap('P01', 1, 'A vigília na doca.\n\nOutra vigília, outra doca.\n\nSó o farol.')])
    expect(Object.fromEntries(await paragrafosPorTermo(banco, ['vigilia', 'doca', 'farol', 'zebra']))).toEqual({ vigilia: 2, doca: 2, farol: 1, zebra: 0 })
    await banco.batch(['DROP TABLE plot_memoria_vocab', 'DROP TABLE plot_memoria', 'DROP TABLE plot_memoria_capitulos'], 'write')
    await sincronizar(banco, 'L', [cap('P01', 1, 'Só o farol.')])
    expect((await paragrafosPorTermo(banco, ['farol'])).get('farol')).toBe(1)
  })
})

describe('consulta dos ecos', () => {
  it('limparPlano tira [autor], rótulos em negrito, IDs e etiquetas, e deixa o conteúdo', () => {
    const plano = '**The Sealed Lock** · ABSENCE, DANGER · Hayes 2\n\n**Authority:** [autor] The seal makes Lior infer. Staging [hipótese].\n\n**Guardrails:** No monologue.\n\n- **Setup · L-02a:** The Vigília port signature (P11–P12, P16), cena S01.'
    const limpo = limparPlano(plano)
    for (const fora of ['autor', 'hipótese', 'Authority', 'Guardrails', 'Hayes', 'L-02a', 'P11', 'P12', 'P16', 'S01', 'Setup', '**']) expect(limpo).not.toContain(fora)
    for (const dentro of ['The Sealed Lock', 'The seal makes Lior infer', 'No monologue', 'The Vigília port signature']) expect(limpo).toContain(dentro)
  })

  it('stopwords: inglês e português por idioma do livro, comparadas sem acento', () => {
    expect(stopwordsDe('en-US').has('whoever')).toBe(true)
    expect(stopwordsDe('en-US').has('não')).toBe(false)
    expect(stopwordsDe('pt-BR').has('nao')).toBe(true)
    expect(stopwordsDe('pt-BR').has('the')).toBe(false)
    expect(stopwordsDe('fr-FR').has('the') && stopwordsDe('fr-FR').has('nao')).toBe(true)
    for (const lista of [stopwordsDe('en-US'), stopwordsDe('pt-BR')]) expect(lista.size).toBeGreaterThanOrEqual(130)
  })

  it('entidadesDoCanon: negrito que abre a linha de tabela ou item de lista, na seção de personagens; descrição não é nome', () => {
    const canon = [
      '# Canon', '', 'Remi aqui no texto corrido não conta.', '', '## Character sheets', '',
      '| Character | Facts |', '|---|---|',
      '| **Lior** | [autor] Forty-four. |',
      '| **Alda, Orna, Dário, Tavi** | Alda is the creditor. |',
      '| **The seller, buyer, and the cell** | Unnamed. |',
      '| **Oresa, Dena, and others at Ilvera** | Sponsors. |',
      '', '## Timeline', '', '| **Moss** | fora da seção de personagens |',
    ].join('\n')
    expect(entidadesDoCanon(canon)).toEqual(['Lior', 'Alda', 'Orna', 'Dário', 'Tavi', 'Oresa', 'Dena'])
    expect(entidadesDoCanon('## Personagens\n\n- **Maria Clara** — a vigia\n- **Zé e Ana** — dupla\n')).toEqual(['Maria Clara', 'Zé', 'Ana'])
    expect(entidadesDoCanon('# Sem seção de elenco\n\n**Lior** aparece.')).toEqual([])
  })

  it('entidadesDoCanon no CANON.md real do livro de ensaio acha o elenco e nenhum termo de descrição', async () => {
    const real = await readFile(join(ENSAIO, 'CANON.md'), 'utf-8').catch(() => undefined)
    if (!real) return
    const nomes = entidadesDoCanon(real)
    for (const n of ['Lior', 'Remi', 'Moss', 'Petra', 'Cora', 'Hollis', 'Alda', 'Bram', 'Ivo', 'Oresa', 'Dena']) expect(nomes).toContain(n)
    for (const n of nomes) expect(n).toMatch(/^\p{Lu}/u)
    expect(nomes.map((n) => n.toLowerCase())).not.toEqual(expect.arrayContaining(['seller', 'cell', 'others']))
  })

  it('termosDaConsulta separa os nomes citados dos demais termos, sem stopwords, sem rótulo e sem número', () => {
    const r = termosDaConsulta('**Authority:** [autor] Whoever tells Dario that his port is closed. Remi, 2 days in the Ossa freight.', { nomes: ['Lior', 'Dário', 'Remi'], idioma: 'en-US' })
    expect(r.nomes).toEqual([['dario'], ['remi']])
    expect(r.termos).toEqual(['tells', 'port', 'closed', 'days', 'ossa', 'freight'])
    for (const fora of ['whoever', 'his', 'the', 'authority', 'autor']) expect(r.termos).not.toContain(fora)
  })

  it('consultaFts liga nomes em OR, AND os termos em OR, e nome composto vira frase; sem um dos lados não há consulta', () => {
    expect(consultaFts([['lior'], ['maria', 'clara']], ['seal', 'port'])).toBe('("lior" OR "maria clara") AND ("seal" OR "port")')
    expect(consultaFts([], ['seal'])).toBeUndefined()
    expect(consultaFts([['lior']], [])).toBeUndefined()
  })

  it('chaveDoTrecho iguala blocos repetidos entre MAPA e CENAS, ignorando marcação e IDs', () => {
    expect(chaveDoTrecho('**Entry:** Lior [autor] shuts the channel (L-02b).')).toBe(chaveDoTrecho('Lior   shuts the channel.'))
  })
})

describe('ecos por cena', () => {
  it('cenasDoPlano acha o bloco que começa pelo id da cena, com ou sem marcação', () => {
    const plano = '### Capítulo\n\n**S1** · Cais, noite. Remi conta caixas.\n\nS2: No portão, Lior espera.\n\nOutro bloco sobre S1 no meio.'
    expect(cenasDoPlano(plano, ['S1', 'S2', 'S3'])).toEqual([
      { id: 'S1', texto: ' · Cais, noite. Remi conta caixas.' },
      { id: 'S2', texto: ': No portão, Lior espera.' },
    ])
  })

  const CANON_TESTE = '## Personagens\n\n| Personagem | Fatos |\n|---|---|\n| **Remi** | Piloto. |\n| **Lior** | Passageiro. |\n| **Dário** | Rival. |\n'

  it('traz até 3 trechos por cena, só de capítulos anteriores, com capítulo e parágrafo, sem repetir parágrafo entre cenas', async () => {
    const banco = novoBanco()
    const p01 = Array.from({ length: 6 }, (_, i) => `Parágrafo ${i + 1}: Remi viu o guindaste do cais ranger e a carga balançar.`).join('\n\n') + '\n\n' + Array.from({ length: 80 }, (_, i) => `Enchimento ${i} sem nada de especial.`).join('\n\n')
    // Um capítulo futuro (P03) já está no índice, com as mesmas palavras da consulta: ele só some do resultado se a busca o exclui de verdade.
    const futuro = 'Remi e o guindaste do cais do futuro não pode aparecer.'
    await sincronizar(banco, 'L', [cap('P03', 3, futuro)])
    expect(await buscar(banco, { livro: 'L', capitulos: ['P03'], consulta: '"guindaste"', limite: 5 })).toHaveLength(1)
    const cenas = [{ titulo: 'Cena S1', texto: 'Remi olha o guindaste do cais' }, { titulo: 'Cena S2', texto: 'Remi vê a carga balançar no guindaste' }]
    // Índice de 86 parágrafos: o limite de raridade é 5 parágrafos, e guindaste, cais e carga estão em 6. Sem termo raro, sem eco.
    expect(await secaoDeEcos(banco, { livro: 'L', aceitosAnteriores: [cap('P01', 1, p01)], consultas: cenas, canon: CANON_TESTE, idioma: 'pt-BR' })).toBeUndefined()
    // Índice curto (3 parágrafos): o piso do limite é 3, e os mesmos termos passam a valer.
    const curto = Array.from({ length: 3 }, (_, i) => `Parágrafo ${i + 1}: Remi viu o guindaste do cais ranger e a carga balançar.`).join('\n\n')
    const banco2 = novoBanco()
    await sincronizar(banco2, 'L', [cap('P03', 3, futuro)])
    const secao = await secaoDeEcos(banco2, { livro: 'L', aceitosAnteriores: [cap('P01', 1, curto)], consultas: cenas, canon: CANON_TESTE, idioma: 'pt-BR' })
    expect(secao).toContain('# Ecos de capítulos anteriores')
    const paragrafos = [...secao!.matchAll(/parágrafo (\d+):/g)].map((m) => m[1])
    expect(new Set(paragrafos).size).toBe(paragrafos.length) // nenhum parágrafo repetido entre as cenas
    expect(paragrafos.length).toBeLessThanOrEqual(3)
    expect(secao).toMatch(/^- Capítulo P01, parágrafo \d+: Parágrafo \d: Remi viu o guindaste/m)
    expect(secao).not.toContain(futuro)
    expect(secao).not.toContain('P03')
  })

  it('sem resultado, sem capítulo anterior ou sem cânone com personagens, a seção não existe', async () => {
    const banco = novoBanco()
    const consultas = [{ titulo: 'Cena S1', texto: 'Remi no cais' }]
    expect(await secaoDeEcos(banco, { livro: 'L', aceitosAnteriores: [], consultas, canon: CANON_TESTE })).toBeUndefined()
    expect(await secaoDeEcos(banco, { livro: 'L', aceitosAnteriores: [cap('P01', 1, 'Nada em comum aqui.')], consultas: [{ titulo: 'Cena S1', texto: 'Remi zebra quimera' }], canon: CANON_TESTE })).toBeUndefined()
    expect(await secaoDeEcos(banco, { livro: 'L', aceitosAnteriores: [cap('P01', 1, 'Remi no cais com a lanterna.')], consultas: [{ titulo: 'Cena S1', texto: 'Remi, cais e lanterna' }], canon: '# Canon sem elenco' })).toBeUndefined()
  })

  const P01_ELENCO = [
    'Remi conferiu o guindaste e a lanterna do cais antes do turno.',
    'Dário apareceu na doca falando da corrida de domingo e da aposta.',
    'Lior olhou a lanterna sozinho, sem dizer o nome de ninguém.',
    'Remi falou com Dário sobre o guindaste e o seguro da carga.',
    ...Array.from({ length: 30 }, (_, i) => `Remi andou pelo cais no turno ${i}, quieto, sem falar com ninguém e sem pressa.`),
  ].join('\n\n')

  it('caso com elenco em comum: só trechos do personagem que também têm os termos da cena', async () => {
    const banco = novoBanco()
    const secao = await secaoDeEcos(banco, { livro: 'L', aceitosAnteriores: [cap('P01', 1, P01_ELENCO)], consultas: [{ titulo: 'Cena S1', texto: 'Dário cobra a aposta da corrida de domingo, e fala do guindaste.' }], canon: CANON_TESTE, idioma: 'pt-BR' })
    expect(secao).toContain('- Capítulo P01, parágrafo 2: Dário apareceu na doca falando da corrida')
    expect(secao).not.toContain('parágrafo 4:') // Dário e guindaste: só um termo da cena, abaixo do mínimo de dois
    for (const l of secao!.match(/^- Capítulo.*$/gm)!) expect(l).toContain('Dário')
    expect(secao).not.toContain('parágrafo 1:') // Remi + guindaste, mas sem Dário: o nome do plano é Dário
    expect(secao).not.toContain('Lior olhou')
  })

  it('uma entidade sozinha não basta: um termo só, ou stopwords e rótulos, não trazem eco', async () => {
    const banco = novoBanco()
    const base = { livro: 'L', aceitosAnteriores: [cap('P01', 1, P01_ELENCO)], canon: CANON_TESTE, idioma: 'pt-BR' }
    // Remi está em 33 parágrafos; "guindaste" em 2; com um termo só (e o resto stopwords) nada volta.
    expect(await secaoDeEcos(banco, { ...base, consultas: [{ titulo: 'Cena S1', texto: 'Remi e o guindaste, com ele, para isso, mais ainda.' }] })).toBeUndefined()
    // Só rótulos, IDs e etiquetas além do nome.
    expect(await secaoDeEcos(banco, { ...base, consultas: [{ titulo: 'Cena S1', texto: '**Authority:** [autor] Remi. **Guardrails:** Remi (L-02a, P11) Hayes 2' }] })).toBeUndefined()
    // Termo comum (turno, em 30 parágrafos) é descartado pelo limite de 5%: Remi + turno + cais não fazem eco.
    expect(await secaoDeEcos(banco, { ...base, consultas: [{ titulo: 'Cena S1', texto: 'Remi, no turno, anda pelo cais.' }] })).toBeUndefined()
  })

  it('termos raros primeiro: o termo raro do fim de um plano longo sobrevive ao corte', async () => {
    const banco = novoBanco()
    const comuns = Array.from({ length: TERMOS_POR_CONSULTA + 6 }, (_, i) => `palavra${i}x`)
    // Cada palavra comum aparece em 8 parágrafos de enchimento (mais que 5% de 60), mas só os parágrafos raros têm nome + raros.
    const enchimento = Array.from({ length: 8 }, () => comuns.join(' ')).join('\n\n')
    const alvo = 'Remi encontrou o astrolábio no fundo do baú de cedro.'
    const p01 = `${enchimento}\n\n${alvo}\n\n${Array.from({ length: 20 }, (_, i) => `Fala ${i} sem importância nenhuma ali.`).join('\n\n')}`
    const plano = `Remi ${comuns.join(' ')} procura o astrolábio, o baú e o cedro.`
    const secao = await secaoDeEcos(banco, { livro: 'L', aceitosAnteriores: [cap('P01', 1, p01)], consultas: [{ titulo: 'Plano, trecho 1', texto: plano }], canon: CANON_TESTE, idioma: 'pt-BR' })
    expect(secao).toContain(alvo)
  })

  it('blocos repetidos do plano (MAPA e CENAS) consultam uma vez só, e o eco não se repete', async () => {
    const banco = novoBanco()
    const consultas = blocosDoPlano('Dário cobra a aposta da corrida de domingo.\n\nOutro bloco sem ninguém.\n\nDário cobra a aposta da corrida de domingo.')
    expect(consultas).toHaveLength(3)
    const secao = await secaoDeEcos(banco, { livro: 'L', aceitosAnteriores: [cap('P01', 1, P01_ELENCO)], consultas, canon: CANON_TESTE, idioma: 'pt-BR' })
    expect(secao!.match(/^## /gm)).toHaveLength(1)
    expect(secao).toContain('## Plano, trecho 1')
    expect(secao).not.toContain('## Plano, trecho 3')
  })

  it('livro em português: a consulta sem acento acha o parágrafo acentuado, e o nome sem acento acha o do cânone', async () => {
    const banco = novoBanco()
    const p01 = ['A vigília de Dário na doca começou ao anoitecer, com o sino da torre.', 'Maria dormiu cedo, sem saber da vigília.', 'O padeiro abriu a venda.'].join('\n\n')
    const secao = await secaoDeEcos(banco, { livro: 'L', aceitosAnteriores: [cap('P01', 1, p01)], consultas: [{ titulo: 'Cena S1', texto: 'Dario mantem a vigilia na doca, sob o sino.' }], canon: CANON_TESTE, idioma: 'pt-BR' })
    expect(secao).toContain('- Capítulo P01, parágrafo 1: A vigília de Dário na doca')
    expect(secao).not.toContain('Maria dormiu')
  })
})

describe('dossiê com ecos', () => {
  const original = ENSAIO
  const extrairSecao = (texto: string, titulo: string) => {
    const linhas = texto.split('\n')
    const nivel = (l: string) => /^(#{1,6})\s/.exec(l)?.[1]?.length
    const inicio = linhas.findIndex((l) => l.trim() === titulo)
    const n0 = nivel(linhas[inicio]!)!
    const fim = linhas.findIndex((l, i) => i > inicio && (nivel(l) ?? 99) <= n0)
    return linhas.slice(inicio, fim < 0 ? undefined : fim).join('\n').trim()
  }
  const planoDoP02 = async (blocos: 'cenas' | 'paragrafos') => {
    const ler = (p: string) => readFile(join(original, p), 'utf-8')
    const secoes = await Promise.all(['MAPA-DE-CAPITULOS', 'CENAS', 'LEDGER'].map(async (a) => extrairSecao(await ler(`planejamento/${a}.md`), '### Capítulo 02 (P02)')))
    const todo = [(await ler('planejamento/CONCEPCAO.md')).trim(), ...secoes].join('\n\n')
    return blocos === 'cenas' ? cenasDoPlano(todo, ['S01']).map((c) => ({ titulo: `Cena ${c.id}`, texto: c.texto })) : blocosDoPlano(secoes.join('\n\n'))
  }
  const temOEnsaio = original !== '' && existsSync(join(original, 'manuscrito/P01.md'))

  // Caso medido: o P02 é a primeira cena do Lior, que não está no P01. Antes da correção, três trechos do P01 voltavam por
  // "the", "his", "whoever" e "port" (PROVA-ECOS.md). O certo é não haver eco.
  it.skipIf(!temOEnsaio)('P01 aceito do livro de ensaio e plano do P02: zero ecos, por cena e por parágrafo do plano', async () => {
    const canon = await readFile(join(original, 'CANON.md'), 'utf-8')
    const p01 = { capitulo: 'P01', ordem: 1, texto: await readFile(join(original, 'manuscrito/P01.md'), 'utf-8') }
    for (const modo of ['cenas', 'paragrafos'] as const) {
      const consultas = await planoDoP02(modo)
      expect(consultas.length).toBeGreaterThan(0)
      expect(await secaoDeEcos(novoBanco(), { livro: 'x', aceitosAnteriores: [p01], consultas, canon, idioma: 'en-US' })).toBeUndefined()
    }
  })

  // Com elenco em comum: Moss aparece em 28 dos 127 parágrafos do P01. Só os que também têm os termos da cena voltam.
  it.skipIf(!temOEnsaio)('plano que cita Moss e traz termos do P01: só parágrafos de Moss com ao menos dois termos da cena', async () => {
    const canon = await readFile(join(original, 'CANON.md'), 'utf-8')
    const texto = await readFile(join(original, 'manuscrito/P01.md'), 'utf-8')
    const secao = await secaoDeEcos(novoBanco(), { livro: 'x', aceitosAnteriores: [{ capitulo: 'P01', ordem: 1, texto }], consultas: [{ titulo: 'Cena S01', texto: 'Moss strips the bunk: the blanket and the pillow stuffed into his bag.' }], canon, idioma: 'en-US' })
    expect(secao).toBeDefined()
    const linhas = secao!.match(/^- Capítulo P01, parágrafo \d+: .+$/gm) ?? []
    expect(linhas.length).toBeGreaterThan(0)
    expect(linhas.length).toBeLessThanOrEqual(ECOS_POR_CENA)
    const p01 = paragrafosDe(texto)
    for (const l of linhas) {
      const par = l.replace(/^- Capítulo P01, parágrafo \d+: /, '')
      expect(p01).toContain(par)
      expect(par).toContain('Moss')
      expect(['blanket', 'pillow', 'bunk', 'bag', 'stuffed', 'strips'].filter((t) => new RegExp(`\\b${t}`, 'i').test(par)).length).toBeGreaterThanOrEqual(2)
    }
  })

  it.skipIf(!temOEnsaio)('o dossiê de P02 do livro de ensaio real (cópia) não traz ecos, e o de P01 também não', async () => {
    const raiz = await pastaTemp('ecos')
    await cp(original, join(raiz, 'livros', 'livro-ensaio'), { recursive: true })
    process.env.PLOT_LIVROS_DIR = join(raiz, 'livros')
    process.env.PLOT_DADOS_DIR = join(raiz, 'dados')
    expect((await montarDossie('livro-ensaio', 'P02')).texto).not.toContain('# Ecos de capítulos anteriores')
    expect((await montarDossie('livro-ensaio', 'P01')).texto).not.toContain('# Ecos de capítulos anteriores')
  })
})

describe('quais pastas são livro', () => {
  // A regra "só é livro a pasta com livro.json válido" mora em `conferirPlano`, o primeiro step do workflow: pasta sem
  // livro.json, com livro.json quebrado ou sem o capítulo bloqueia a run antes de qualquer chamada.
  it('só a subpasta com livro.json válido passa; pasta sem livro.json, livro.json quebrado ou incompleto e arquivo solto bloqueiam', async () => {
    const raiz = await pastaTemp('livros')
    process.env.PLOT_LIVROS_DIR = join(raiz, 'livros')
    await criarLivro(join(raiz, 'livros')) // livro-teste, válido
    await mkdir(join(raiz, 'livros', 'sem-livro-json', 'manuscrito'), { recursive: true })
    await mkdir(join(raiz, 'livros', 'quebrado'), { recursive: true })
    await writeFile(join(raiz, 'livros', 'quebrado', 'livro.json'), '{ nao e json')
    await mkdir(join(raiz, 'livros', 'incompleto'), { recursive: true })
    await writeFile(join(raiz, 'livros', 'incompleto', 'livro.json'), JSON.stringify({ language: 'pt-BR', chapters: [] }))
    await writeFile(join(raiz, 'livros', 'DEV-DRIVE.md'), 'solto')
    expect((await conferirPlano(LIVRO, 'P02')).bloqueios).toEqual([])
    expect((await conferirPlano('sem-livro-json', 'P01')).bloqueios).toEqual(['O livro "sem-livro-json" não tem livro.json.'])
    expect((await conferirPlano('quebrado', 'P01')).bloqueios[0]).toMatch(/^O livro\.json de "quebrado" não é válido/)
    expect((await conferirPlano('incompleto', 'P01')).bloqueios[0]).toMatch(/^O livro\.json de "incompleto" não é válido/)
    expect((await conferirPlano('DEV-DRIVE.md', 'P01')).bloqueios).toEqual(['O livro "DEV-DRIVE.md" não tem livro.json.'])
  })
})

// Achado 2 da auditoria contra o Bun (06/12/2026): os ecos estavam mortos nos 32 capítulos do livro real. O plano real
// abre a seção com `### Capítulo 02 (P02)` e segue em lista, sem linha em branco; o CANON lista "Lior Mendes" e o
// plano diz "Lior" ou "Leal"; e a raridade dos termos vinha do índice global, com outros livros dentro.
describe('ecos no formato do livro real', () => {
  const CANON_REAL = '## Personagens\n\n- **Remi Costa** (P)\n  - Narrador.\n- **Lior Mendes** (L)\n  - Capitão.\n- **Tomás Leal** (A)\n  - Sargento.\n'

  it('paragrafosDe tira o cabeçalho linha a linha e guarda o resto do bloco', () => {
    const secao = '### Capítulo 02 (P02)\n- **Em cena:** P = Remi Costa, narrador · L = Lior Mendes, treinando.\n- **Onde e quando:** Ilha do Farol, agosto.'
    expect(paragrafosDe(secao)).toEqual(['- **Em cena:** P = Remi Costa, narrador · L = Lior Mendes, treinando.\n- **Onde e quando:** Ilha do Farol, agosto.'])
    expect(paragrafosDe('### Só título')).toEqual([])
  })

  it('termosDaConsulta aceita o prenome ou o sobrenome de nome composto do CANON', () => {
    const r = termosDaConsulta('A conta que os cinco vão no navio; Leal dá a notícia e Lior some.', { nomes: ['Remi Costa', 'Lior Mendes', 'Tomás Leal'], idioma: 'pt-BR' })
    expect(r.nomes).toEqual([['lior'], ['leal']])
    for (const n of ['lior', 'leal']) expect(r.termos).not.toContain(n)
    // O nome inteiro, quando aparece, vale por cada parte: a prosa costuma usar só uma delas.
    expect(termosDaConsulta('Lior Mendes mente sobre o hospital.', { nomes: ['Lior Mendes'], idioma: 'pt-BR' }).nomes).toEqual([['lior'], ['mendes']])
  })

  it('a raridade dos termos conta só os capítulos anteriores do livro, não o índice inteiro', async () => {
    const banco = novoBanco()
    // Outro livro no mesmo banco, com os termos da cena em muitos parágrafos: no índice global eles seriam comuns.
    await sincronizar(banco, 'OUTRO', [cap('X01', 1, Array.from({ length: 40 }, (_, i) => `O hospital e o corredor ${i} da plataforma.`).join('\n\n'))])
    const p01 = ['Lior Mendes estava no corredor do hospital, enorme, sem ser da família.', ...Array.from({ length: 20 }, (_, i) => `Linha ${i} do laboratório sem nada.`)].join('\n\n')
    const secao = await secaoDeEcos(banco, { livro: 'L', aceitosAnteriores: [cap('P01', 1, p01)], consultas: [{ titulo: 'Plano, trecho 1', texto: 'Lior Mendes diz que não esteve no hospital; P reconhece o homem do corredor.' }], canon: CANON_REAL, idioma: 'pt-BR' })
    expect(secao).toContain('- Capítulo P01, parágrafo 1: Lior Mendes estava no corredor do hospital')
  })

  it('plano no formato real (cabeçalho colado na lista, nome composto) gera eco no dossiê', async () => {
    const banco = novoBanco()
    const p01 = ['No corredor da UTI havia um homem enorme que não era da família.', 'Lior Mendes ficou parado junto à porta do corredor da UTI, enorme.', ...Array.from({ length: 20 }, (_, i) => `Parágrafo ${i} de outra coisa.`)].join('\n\n')
    const plano = '### Capítulo 02 (P02)\n- **Em cena:** P = Remi, narrador · L = Lior, que P reconhece como o homem enorme do corredor da UTI.\n- **Função:** o encontro desastroso.'
    const secao = await secaoDeEcos(banco, { livro: 'L', aceitosAnteriores: [cap('P01', 1, p01)], consultas: blocosDoPlano(plano), canon: CANON_REAL, idioma: 'pt-BR' })
    expect(secao).toContain('Lior Mendes ficou parado junto à porta do corredor da UTI')
  })
})
