// Validação literária do parecer do auditor: o que o schema (zod) não alcança.
//
// reescrito sobre o tipo do parecer deste motor e devolvendo a lista de erros em português.
//
// O que confere:
// - toda citação de finding `candidate` e toda citação da continuidade (fatos, fios, compromissos) existe no
//   capítulo auditado e é única (`findCitation`);
// - `comparison` existe no texto-base da auditoria anterior;
// - `plan_omission.requirement.quote` existe no dossiê (é citação do plano, não do capítulo);
// - as transições de fatos e fios são válidas contra a continuidade já aceita;
// - veredito e findings coerentes: `revise` tem ao menos um `required`, `pass` não tem nenhum;
// - na reauditoria com trechos alterados, `changedSpanChecks` responde cada trecho uma vez, e `finding` só com um
//   finding que a citação do parecer atual liga ao trecho.
//
// - (auditoria cega 3, E1) quando o capítulo declara `sceneIds`, `sceneCoverage` traz exatamente esses IDs, cada um uma vez; sem
//   cenas declaradas continua opcional. Na reauditoria, todo `required` do parecer anterior aparece em `resolutions`, uma vez
//   (resolvido ou não). É o que o prompt do auditor já pede: "liste cada uma em `sceneCoverage`" e "registre em `resolutions`
//   cada `required` anterior uma vez" (agents/papeis/auditor.ts); o validador só passou a cobrar o que o prompt pede.
//
//   (initial só na primeira auditoria, salvo optional novo na reauditoria; unresolved só para required anterior e continua required; regression com comparison
//   e reason; critical_existing com criterion, requirement ou authority_conflict), IDs de finding e de resolução sem
//   repetição, resolução só de required anterior, `authority_conflict` e `scope` sempre required e com veredito `blocked`,
//   `blocked` só com um deles, `pass` com todas as resoluções `resolved`, `unresolved` com o finding reapresentado, e o
//   formato `A-<capítulo>-<n>` dos compromissos, com os campos preenchidos e sem repetir no delta.
//
// Não confere: se `covered` é verdadeiro.

import { findCitation } from './citacao'
import { validarTransicoes, type ContinuidadeAcumulada, type DeltaDeContinuidade } from './continuidade'
import { CATEGORIAS_VOZ_PERMITIDAS, CATEGORIAS_VOZ_SEM_TETO, CONTINUIDADE_VAZIA, type Parecer, type ParecerFactual, type ParecerVoz } from './parecer'
import type { TrechoAlterado } from './trechos'

const DICA = 'Use um trecho contínuo e único copiado literalmente do capítulo.'

type Ligavel = TrechoAlterado & { ligados: Set<string> }

/** Liga o finding aos trechos que a citação cruza; devolve se cruzou algum (`linkSpanFindings` do Bun, politica.js:3273-3286). */
function ligar(trechos: Ligavel[], campo: 'candidateLines' | 'baseLines', local: { startLine?: number; endLine?: number }, id: string): boolean {
  if (local.startLine === undefined || local.endLine === undefined) return false
  let tocou = false
  for (const trecho of trechos) {
    const linhas = trecho[campo]
    const cruza = linhas.start === linhas.endExclusive ? local.startLine < linhas.start && local.endLine >= linhas.start : local.startLine < linhas.endExclusive && local.endLine >= linhas.start
    if (cruza) {
      trecho.ligados.add(id)
      tocou = true
    }
  }
  return tocou
}

export type EntradaDaValidacao = {
  parecer: Parecer
  capitulo: string
  /** Texto auditado agora. */
  candidato: string
  dossie: string
  /** Continuidade já aceita, antes deste capítulo. */
  acumulada: ContinuidadeAcumulada
  /** Texto da auditoria anterior (só na reauditoria). */
  base?: string
  /** Trechos alterados entre `base` e `candidato` (vazio quando não há reauditoria). */
  trechos: readonly TrechoAlterado[]
  /** IDs das cenas que o capítulo declara (`sceneIds` do livro.json); vazio ou ausente quando não declara. */
  cenas?: readonly string[]
  /** IDs dos `required` do parecer anterior (só na reauditoria): todos precisam estar em `resolutions`. */
  requiredAnteriores?: readonly string[]
  /**
   * Continuidade da auditoria anterior do mesmo capítulo (na reauditoria) ou a já aceita dele (na aplicação de ato).
   * Com ela, a reauditoria que zera fatos ou fios que ela tinha é recusada (`conferirContinuidadeIntegral`).
   */
  continuidadeAnterior?: DeltaDeContinuidade
  /** Quem registrou a `continuidadeAnterior`, para o aviso nomear (`quemRegistrouOAceite`); sem ele, a auditoria anterior. */
  anteriorRegistradaPor?: string
}

/** Quem registrou a `continuidadeAnterior` que veio da reauditoria: o parecer anterior do auditor. */
export const AUDITORIA_ANTERIOR = 'a auditoria anterior'

/**
 * Quem registrou a continuidade aceita de um capítulo (`registradoPor` do continuidade.json): o registrador da memória ou,
 * se ele falhou, o auditor. Capítulo aceito antes do campo não diz, e o aviso fala do aceite.
 */
export function quemRegistrouOAceite(registradoPor: 'registrador' | 'auditor' | undefined): string {
  if (registradoPor === 'registrador') return 'o registrador da memória'
  if (registradoPor === 'auditor') return 'o auditor'
  return 'o aceite do capítulo'
}

/** Lista de problemas do parecer, em português; vazia quando o parecer vale. */
export function validarParecer(entrada: EntradaDaValidacao): string[] {
  return validarNucleoParecer(entrada, { checarCenas: true, checarContinuidade: true })
}

/** Validação do parecer do Auditor Factual (`sceneCoverage` conferido; continuidade só se preenchida). */
export function validarParecerFactual(entrada: Omit<EntradaDaValidacao, 'parecer'> & { parecer: ParecerFactual }): string[] {
  const c = entrada.parecer.continuity ?? CONTINUIDADE_VAZIA
  const temContinuidade = Boolean(c.summary.trim() || c.facts.length || c.openThreads.length || c.commitments?.length || c.revelacoes?.length)
  return validarNucleoParecer(
    { ...entrada, parecer: { ...entrada.parecer, continuity: c } },
    { checarCenas: true, checarContinuidade: temContinuidade },
  )
}

/** Validação do parecer do Auditor de Voz (sem `sceneCoverage` nem `continuity`, com validação de `category`). */
export function validarParecerVoz(entrada: Omit<EntradaDaValidacao, 'parecer' | 'cenas'> & { parecer: ParecerVoz }): string[] {
  const erros = validarNucleoParecer(
    { ...entrada, cenas: [], parecer: { ...entrada.parecer, continuity: CONTINUIDADE_VAZIA } },
    { checarCenas: false, checarContinuidade: false },
  )
  for (const f of entrada.parecer.findings) {
    if (f.category === undefined) continue
    if (!CATEGORIAS_VOZ_PERMITIDAS.has(f.category)) {
      erros.push(`Achado ${f.id}: category "${f.category}" inválida no auditor de voz; use recitacao, deriva_registro, tique_ficha, voice, pacing ou scope.`)
      continue
    }
    if (f.basis === 'initial' && CATEGORIAS_VOZ_SEM_TETO.has(f.category) && f.severity !== 'required') {
      erros.push(`Achado ${f.id}: a categoria "${f.category}" na auditoria inicial exige severity "required".`)
    }
  }
  return erros
}

function validarNucleoParecer(
  entrada: EntradaDaValidacao,
  opcoesValidacao: { checarCenas: boolean; checarContinuidade: boolean },
): string[] {
  const { parecer, candidato, dossie, acumulada, base, capitulo } = entrada
  const erros: string[] = []
  const trechos: Ligavel[] = entrada.trechos.map((t) => ({ ...t, ligados: new Set<string>() }))
  const opcoes = trechos.length ? { lineNumbers: true } : undefined

  if (parecer.chapterId !== capitulo) erros.push(`chapterId é "${parecer.chapterId}", mas o capítulo auditado é "${capitulo}".`)

  const cenas = opcoesValidacao.checarCenas ? (entrada.cenas ?? []) : []
  if (cenas.length) {
    const dadas = (parecer.sceneCoverage ?? []).map((c) => c.id)
    const faltam = cenas.filter((id) => !dadas.includes(id))
    const sobram = [...new Set(dadas.filter((id) => !cenas.includes(id)))]
    const repetidas = [...new Set(dadas.filter((id, i) => dadas.indexOf(id) !== i))]
    if (faltam.length || sobram.length || repetidas.length) {
      erros.push(
        `sceneCoverage precisa listar exatamente as cenas do capítulo (${cenas.join(', ')}), cada uma uma vez` +
          `${faltam.length ? `; faltam: ${faltam.join(', ')}` : ''}${sobram.length ? `; não são do capítulo: ${sobram.join(', ')}` : ''}${repetidas.length ? `; repetidas: ${repetidas.join(', ')}` : ''}.`,
      )
    }
  }
  const dadasResolucoes = parecer.resolutions.map((r) => r.findingId)
  const semResolucao = (entrada.requiredAnteriores ?? []).filter((id) => !dadasResolucoes.includes(id))
  if (semResolucao.length) erros.push(`resolutions precisa registrar cada required da auditoria anterior (resolved ou unresolved); faltam: ${semResolucao.join(', ')}.`)

  const required = parecer.findings.filter((a) => a.severity === 'required').length
  if (parecer.verdict === 'revise' && required === 0) erros.push('O veredito "revise" exige pelo menos um finding com severity "required"; sem eles, devolva "pass".')
  if (parecer.verdict === 'pass' && required > 0) erros.push('O veredito "pass" não pode ter finding com severity "required"; devolva "revise" ou tire o finding.')

  for (const achado of parecer.findings) {
    const e = achado.evidence
    let tocaTrecho = false
    if (e.kind === 'candidate') {
      const local = findCitation(candidato, e.quote, opcoes)
      if (!local.ok) erros.push(`Achado ${achado.id}: a citação não está no capítulo (${local.error}). ${DICA}`)
      else tocaTrecho = ligar(trechos, 'candidateLines', local, achado.id) || tocaTrecho
    }
    if (e.kind === 'plan_omission') {
      // A citação do plano só prova que a exigência existe: nada se liga a ela por posição. Trecho que o dossiê
      // repete (o plano do capítulo e o mapa do livro costumam dizer a mesma coisa) basta existir.
      const local = findCitation(dossie, e.requirement.quote)
      if (!local.ok && !local.ambiguous) erros.push(`Achado ${achado.id}: a citação do plano (requirement.quote) não está no dossiê (${local.error}).`)
    }
    for (const comparacao of achado.comparison ?? []) {
      const local = findCitation(base ?? '', comparacao.quote, opcoes)
      if (!local.ok) erros.push(`Achado ${achado.id}: a citação de comparison não está no texto da auditoria anterior (${local.error}).`)
      else tocaTrecho = ligar(trechos, 'baseLines', local, achado.id) || tocaTrecho
    }
    // auditoria contra o Bun, achado 5b.
    if (trechos.length && achado.basis === 'regression' && !tocaTrecho) {
      erros.push(`Achado ${achado.id}: basis "regression" exige citação (no candidato ou em comparison) que toque um trecho alterado.`)
    }
    if (tocaTrecho && achado.basis === 'critical_existing') {
      erros.push(`Achado ${achado.id}: a citação toca um trecho alterado; use basis "regression", não "critical_existing".`)
    }
  }

  if (opcoesValidacao.checarContinuidade) {
    erros.push(...conferirContinuidade(parecer.continuity, candidato, acumulada, entrada.continuidadeAnterior, entrada.anteriorRegistradaPor))
  }

  erros.push(...conferirRegrasDoBun(parecer, base !== undefined || entrada.requiredAnteriores !== undefined, entrada.requiredAnteriores ?? []))

  if (trechos.length) {
    // Regra única (a mesma está escrita no pedido, em `pedidoDeTrechosAlterados`): `finding` aceita o ID de um finding
    // do parecer anterior ligado ao trecho (`trecho.findings`, resolvido ou não) ou de um do parecer atual cuja
    // citação cai no trecho (`ligados`); `ok` só quando nenhum dos dois existe.
    const faltam = new Map(trechos.map((t) => [t.spanId, new Set([...(t.findings ?? []), ...t.ligados])]))
    for (const item of parecer.changedSpanChecks ?? []) {
      const ligados = faltam.get(item.spanId)
      if (!ligados) {
        erros.push(`changedSpanChecks: trecho desconhecido ou repetido: ${item.spanId}.`)
        continue
      }
      const invalido = item.status === 'finding' ? !item.findingId || !ligados.has(item.findingId) : item.findingId !== undefined || ligados.size > 0
      if (invalido) {
        const lista = [...ligados].join(', ') || 'nenhum'
        erros.push(`changedSpanChecks: ${item.spanId} com status "${item.status}" não bate com os findings ligados ao trecho (${lista}): finding do parecer anterior ligado a ele ou do parecer atual com citação nele.`)
      }
      faltam.delete(item.spanId)
    }
    if (faltam.size) erros.push(`changedSpanChecks sem resposta para: ${[...faltam.keys()].join(', ')}.`)
  }
  return erros
}

/**
 * Conferência da continuidade, comum ao `continuity` do auditor e ao delta do registrador: toda citação (fato, fio,
 * compromisso, revelação) está no capítulo e é única, as transições valem contra o acumulado e, havendo a continuidade
 * anterior do mesmo capítulo, nenhum item dela que continua no texto some (`conferirContinuidadeIntegral`).
 */
export function conferirContinuidade(
  c: DeltaDeContinuidade,
  candidato: string,
  acumulada: ContinuidadeAcumulada,
  continuidadeAnterior?: DeltaDeContinuidade,
  anteriorRegistradaPor?: string,
): string[] {
  const erros: string[] = []
  const noCapitulo = (rotulo: string, citacao: string) => {
    const local = findCitation(candidato, citacao)
    if (!local.ok) erros.push(`Continuidade, ${rotulo}: a citação não está no capítulo (${local.error}). ${DICA}`)
  }
  for (const fato of c.facts) noCapitulo(`fato ${fato.id}`, fato.quote)
  for (const fio of c.openThreads) noCapitulo(`fio ${fio.id}`, fio.evidence)
  for (const compromisso of c.commitments ?? []) noCapitulo(`compromisso ${compromisso.id}`, compromisso.quote)
  for (const revelacao of c.revelacoes ?? []) noCapitulo(`revelação de ${revelacao.factId}`, revelacao.quote)
  const transicao = validarTransicoes(c, acumulada)
  if (transicao) erros.push(`Continuidade: ${transicao}.`)
  if (continuidadeAnterior) erros.push(...conferirContinuidadeIntegral(continuidadeAnterior, c, candidato, anteriorRegistradaPor))
  return erros
}

/**
 * Validação do delta do registrador da memória: as mesmas conferências do `continuity` do auditor (`conferirContinuidade`
 * e as regras de compromisso de `conferirCompromissos`). `continuidadeAnterior` é a continuidade já aceita deste capítulo,
 * quando houver (aplicação de revisão de ato).
 */
export function validarRegistro(entrada: {
  delta: DeltaDeContinuidade
  candidato: string
  acumulada: ContinuidadeAcumulada
  continuidadeAnterior?: DeltaDeContinuidade
  /** Quem registrou a `continuidadeAnterior` (`quemRegistrouOAceite`). */
  anteriorRegistradaPor?: string
}): string[] {
  return [
    // A continuidade anterior do registrador é sempre a do aceite; sem quem a registrou, o aviso fala do aceite.
    ...conferirContinuidade(entrada.delta, entrada.candidato, entrada.acumulada, entrada.continuidadeAnterior, entrada.anteriorRegistradaPor ?? quemRegistrouOAceite(undefined)),
    ...conferirCompromissos(entrada.delta),
  ]
}

/**
 * A continuidade do parecer é sempre o delta do capítulo inteiro contra os capítulos aceitos anteriores, também na
 * reauditoria: é ela que o `promover` grava no continuidade.json. Porte do Bun, que promove "o delta de continuidade do
 * texto final" e confere o delta de toda auditoria `pass` contra o
 * acumulado dos aceitos. A reauditoria que devolve só o que o patch mudou zera os fatos
 * e os fios (P01 do livro real: rodada-04 com 8 fatos e 4 fios, rodada-06 com 0 e 0, e o continuidade.json gravou 0 e 0).
 * Regra do motor: se a rodada anterior tinha fatos ou fios e esta não traz nenhum, o parecer é recusado.
 *
 * Segunda auditoria contra o Bun, achado 5a: o zeramento total não bastava (uma queda de 8 para 1 fato, ou o compromisso
 * do P02 real que foi de 1 para 0, passavam). Item a item: o fato, o fio, o compromisso e a revelação da rodada anterior
 * cuja citação continua no `candidato` têm que reaparecer (mesmo ID; a revelação, mesmo fato e mesma citação ou mesmas
 * pessoas), com o status que for, que é a transição explícita. Só sai o item cujo texto deixou o capítulo.
 */
export function conferirContinuidadeIntegral(
  anterior: DeltaDeContinuidade,
  atual: DeltaDeContinuidade,
  candidato: string,
  quemRegistrou: string = AUDITORIA_ANTERIOR,
): string[] {
  const erros: string[] = []
  const dica = 'A continuidade é o delta do capítulo inteiro contra os capítulos aceitos, não só o que o patch mudou: repita os fatos e fios que o candidato ainda estabelece.'
  if (anterior.facts.length && !atual.facts.length) erros.push(`Continuidade: ${quemRegistrou} registrou ${anterior.facts.length} fato(s) e esta resposta zerou os fatos. ${dica}`)
  if (anterior.openThreads.length && !atual.openThreads.length) erros.push(`Continuidade: ${quemRegistrou} registrou ${anterior.openThreads.length} fio(s) e esta resposta zerou os fios. ${dica}`)
  const aindaNoCapitulo = (citacao: string) => {
    const local = findCitation(candidato, citacao)
    return local.ok || local.ambiguous === true
  }
  const sumiu = (rotulo: string, citacao: string) =>
    erros.push(`Continuidade: ${rotulo}, que ${quemRegistrou} registrou, sumiu, e a citação dele ("${citacao.length > 80 ? `${citacao.slice(0, 80)}…` : citacao}") continua no capítulo. Repita-o com o mesmo ID e o status que valer agora.`)
  const ids = (itens: ReadonlyArray<{ id: string }> | undefined) => new Set((itens ?? []).map((i) => i.id))
  const fatos = ids(atual.facts)
  const fios = ids(atual.openThreads)
  const compromissos = ids(atual.commitments)
  for (const f of anterior.facts) if (!fatos.has(f.id) && aindaNoCapitulo(f.quote)) sumiu(`o fato ${f.id}`, f.quote)
  for (const t of anterior.openThreads) if (!fios.has(t.id) && aindaNoCapitulo(t.evidence)) sumiu(`o fio ${t.id}`, t.evidence)
  for (const c of anterior.commitments ?? []) if (!compromissos.has(c.id) && aindaNoCapitulo(c.quote)) sumiu(`o compromisso ${c.id}`, c.quote)
  const mesmasPessoas = (a: readonly string[], b: readonly string[]) => a.length === b.length && a.every((p) => b.includes(p))
  for (const r of anterior.revelacoes ?? []) {
    const presente = (atual.revelacoes ?? []).some((x) => x.factId === r.factId && (x.quote === r.quote || mesmasPessoas(x.quem, r.quem)))
    if (!presente && aindaNoCapitulo(r.quote)) sumiu(`a revelação do fato ${r.factId} (${r.quem.join(', ')})`, r.quote)
  }
  return erros
}

/**
 * Reauditoria confere (07/12/2026). No Bun, a reauditoria não começa do zero: cada required anterior vira `resolved` ou
 * `unresolved`, o problema que a revisão criou é `regression` e precisa tocar um trecho alterado, e o problema preexistente
 * só entra como `critical_existing` "grave", com critério explícito (
 * politica.js:3380-3486). O motor Inngest seguia essas bases, mas o prompt da Fase 1 (10304cf) mandou apontar como required
 * qualquer erro objetivo achado no resto do capítulo; no livro real (livro de ensaio, P09 e P10), cada reauditoria trouxe um
 * `critical_existing` required novo e pequeno, e as voltas do ciclo se esgotaram.
 *
 * Regra do motor, por decisão do autor: na reauditoria, só nasce required novo nas linhas alteradas (`regression`, que o
 * `validarParecer` já obriga a tocar um trecho). O `critical_existing` required vira `optional` e vai para os opcionais em
 * aberto; o impasse estrutural (`authority_conflict` ou `scope`, sempre `blocked`) fica como está. Sem required restante, o
 * `revise` vira `pass` (as resoluções já estão todas `resolved`, porque `unresolved` reapresenta um required). Divergência
 * do Bun, de propósito e mínima: o Bun aceitava o `critical_existing` required.
 */
export function rebaixarNovosForaDosTrechos(
  parecer: Parecer,
  reauditoria: boolean,
  // Atualização (09/12/2026, beta): contradição factual que o auditor achou não fica no aceito por desenho. Enquanto o
  // ciclo ainda tem rodada, o `critical_existing` factual (F-) segue required e o revisor corrige; só na última vira opcional.
  manterFactuais = false,
): { parecer: Parecer; rebaixados: string[] } {
  if (!reauditoria) return { parecer, rebaixados: [] }
  const rebaixados: string[] = []
  const findings = parecer.findings.map((a) => {
    if (a.severity !== 'required' || a.basis !== 'critical_existing') return a
    if (manterFactuais && a.id.startsWith('F-')) return a
    if (a.evidence.kind === 'authority_conflict' || a.evidence.kind === 'scope') return a
    rebaixados.push(a.id)
    return { ...a, severity: 'optional' as const }
  })
  if (!rebaixados.length) return { parecer, rebaixados }
  const restaRequired = findings.some((a) => a.severity === 'required')
  const verdict = parecer.verdict === 'revise' && !restaRequired ? 'pass' : parecer.verdict
  return { parecer: { ...parecer, findings, verdict }, rebaixados }
}

const ID_DE_COMPROMISSO = /^A-[A-Za-z0-9]+-\d+$/

/**
 * Regras do `validateAuditorOutput` e do `validateCommitments` do Bun (politica.js:3309-3521, 3589-3606) que o schema e
 * `validarParecer` ainda não cobriam. `reauditoria` é haver texto da auditoria anterior; `requiredAnteriores`, os IDs dos
 * required do parecer anterior. Devolve todos os problemas, não só o primeiro.
 */
export function conferirRegrasDoBun(parecer: Parecer, reauditoria: boolean, requiredAnteriores: readonly string[]): string[] {
  const erros: string[] = []
  const anteriores = new Set(requiredAnteriores)

  if (!reauditoria && parecer.resolutions.length) erros.push('A primeira auditoria exige resolutions vazias.')
  const resolvidos = new Set<string>()
  for (const r of parecer.resolutions) {
    if (reauditoria && !anteriores.has(r.findingId)) erros.push(`Resolução de findingId que não era required no parecer anterior: ${r.findingId}.`)
    if (resolvidos.has(r.findingId)) erros.push(`Resolução repetida para ${r.findingId}.`)
    resolvidos.add(r.findingId)
  }

  const ids = new Set<string>()
  const reapresentados = new Set<string>()
  let required = false
  let impasse = false
  for (const f of parecer.findings) {
    if (ids.has(f.id)) erros.push(`ID de finding repetido: ${f.id}.`)
    ids.add(f.id)
    if (f.severity === 'required') required = true
    if (!reauditoria && f.basis !== 'initial') erros.push(`Achado ${f.id}: a primeira auditoria só admite basis "initial" (veio "${f.basis}").`)
    // Divergência do Bun, de propósito: o optional novo na reauditoria pode vir como "initial" (o livro real tem parecer
    // assim, aceito hoje: livro de ensaio/pareceres/P02/rodada-06.json); só o required é cobrado.
    if (reauditoria && f.basis === 'initial' && f.severity === 'required') erros.push(`Achado ${f.id}: a reauditoria não admite basis "initial"; use unresolved, regression ou critical_existing.`)
    if (f.basis === 'unresolved') {
      if (!anteriores.has(f.id)) erros.push(`Achado ${f.id}: basis "unresolved" só vale para um required do parecer anterior, com o mesmo ID.`)
      if (f.severity !== 'required') erros.push(`Achado ${f.id}: basis "unresolved" continua com severity "required".`)
      reapresentados.add(f.id)
    }
    if (f.basis === 'regression') {
      if (!f.comparison?.length) erros.push(`Achado ${f.id}: basis "regression" exige comparison com o trecho da base.`)
      if (!f.reason?.trim()) erros.push(`Achado ${f.id}: basis "regression" exige reason com o nexo causal.`)
    }
    const e = f.evidence
    if (f.basis === 'critical_existing') {
      const temCriterio = e.kind === 'candidate' && Boolean(e.criterion)
      if (!temCriterio && e.kind !== 'plan_omission' && e.kind !== 'authority_conflict') {
        erros.push(`Achado ${f.id}: basis "critical_existing" exige evidence.criterion, requirement (plan_omission) ou authority_conflict.`)
      }
    }
    if (e.kind === 'authority_conflict' || e.kind === 'scope') {
      impasse = true
      const rotulo = e.kind === 'scope' ? 'scope' : 'authority_conflict'
      if (e.kind === 'scope' && f.category !== 'scope') erros.push(`Achado ${f.id}: evidence scope só admite category "scope".`)
      if (f.severity !== 'required') erros.push(`Achado ${f.id}: ${rotulo} exige severity "required".`)
      if (parecer.verdict !== 'blocked') erros.push(`Achado ${f.id}: ${rotulo} exige veredito "blocked".`)
    }
  }

  if (parecer.verdict === 'pass' && parecer.resolutions.some((r) => r.status !== 'resolved')) erros.push('O veredito "pass" exige todas as resolutions como "resolved".')
  if (parecer.verdict === 'revise') {
    for (const r of parecer.resolutions) {
      if (r.status === 'unresolved' && !reapresentados.has(r.findingId)) erros.push(`Resolução unresolved de ${r.findingId} sem o finding reapresentado com basis "unresolved".`)
    }
  }
  if (parecer.verdict === 'blocked' && (!required || !impasse)) erros.push('O veredito "blocked" exige ao menos um required com evidence authority_conflict ou scope.')

  erros.push(...conferirCompromissos(parecer.continuity))
  return erros
}

/** Compromissos do delta (`validateCommitments` do Bun, politica.js:3589-3606): campos preenchidos, ID `A-<capítulo>-<n>`, sem repetir. */
export function conferirCompromissos(delta: DeltaDeContinuidade): string[] {
  const erros: string[] = []
  const compromissos = new Set<string>()
  for (const c of delta.commitments ?? []) {
    for (const campo of ['id', 'quem', 'oque', 'quando', 'onde', 'quote'] as const) {
      if (!c[campo].trim()) erros.push(`Compromisso ${c.id || '?'} sem ${campo}.`)
    }
    if (!ID_DE_COMPROMISSO.test(c.id)) erros.push(`Compromisso com ID fora do formato A-<capítulo>-<n>: ${c.id}.`)
    if (compromissos.has(c.id)) erros.push(`Compromisso repetido no mesmo delta: ${c.id}.`)
    compromissos.add(c.id)
  }
  return erros
}
