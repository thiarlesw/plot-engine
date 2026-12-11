// Aplicação automática dos achados `Gravidade: erro` (e, em ato comum, `risco`) de um parecer de ato ou do livro inteiro.
// Para cada capítulo afetado (em ordem), chama o revisor com edições cirúrgicas, reaudita o capítulo
// inteiro com o auditor (inclusive recalculando continuidade) e confere a continuidade global acumulada
// antes de atualizar o manuscrito e o `continuidade.json`. A continuidade gravada é a do registrador da memória (07/12/2026),
// com a já aceita do capítulo na conferência item a item; se ele falha, fica a do último parecer do auditor, com aviso.
import { conferirBaseFormal, configBaseFormalDoDossie, idiomaDoDossie, listaDeOcorrencias } from '../livro/base-formal'
import { acumularContinuidade } from '../livro/continuidade'
import { clienteDoBanco } from '../banco'
import { type Dossie, gravarParecerAplicacaoAto, lerAceitos, lerContinuidade, lerDefinicao, lerTexto, montarDossie, promoverComFatosNovos, promoverCorrecaoDeAto } from '../livro/livro'
import { secaoDeFatosDosTrechos } from '../memoria/ecos'
import { type Achado, type Parecer, parecerSchema, trechoDoAchado } from '../livro/parecer'
import type { AchadoDeAto } from '../livro/parecer-de-ato'
import { pedidoAuditor, pedidoRevisor } from '../livro/pedidos'
import { aplicarRevisaoPura, contarPalavras, revisaoSchema } from '../livro/revisao'
import { buildChangedSpans, vincularFindingsAosTrechos } from '../livro/trechos'
import { AUDITORIA_ANTERIOR, quemRegistrouOAceite, rebaixarNovosForaDosTrechos, validarParecer } from '../livro/validacao'
import { chamarEstruturadoInngest, type StepToolsBasico } from './chamada-estruturada'
import { gravarDossieDaRun, lerDossieDaRun } from './dossie-da-run'
import { registrarContinuidade } from './registro-de-continuidade'
import { exigirDonaAtiva } from './runs'

const TETO_RODADAS_APLICACAO = 2

export type PendenciaDeAplicacao = {
  capitulo: string
  id: string
  problema: string
  trecho: string
  motivo: string
}

export type CapituloCorrigidoDeAto = {
  capitulo: string
  commit: string
  arquivo: string
  errosResolvidos: number
}

export type ResultadoAplicacaoDeAto = {
  errosEncontrados: number
  errosAplicados: number
  capitulosCorrigidos: CapituloCorrigidoDeAto[]
  /** Só `erro` não aplicado: é o que bloqueia. */
  pendencias: PendenciaDeAplicacao[]
  /** `risco` aplicado: conta à parte, para `errosAplicados` continuar sendo só de `erro`. */
  riscosAplicados: number
  /** `risco` que o revisor não aplicou: não bloqueia, vai ao relatório do autor (o que for objetivo, o motor tentou corrigir). */
  riscosNaoAplicados: AchadoDeAto[]
  /** O que o motor conferiu e não trava, como o capítulo corrigido abaixo do mínimo (segunda auditoria, achado 3c). */
  avisos: string[]
}

// O revisor só conhece `required`. Quando o achado do parecer é `risco`, a instrução avisa que não é erro de fato (é
// repetição ou desgaste entre capítulos, que a VOZ trata como defeito) e que a sugestão pode não ser edição de prosa:
// nesse caso o blocker é a resposta certa, e o risco segue ao autor sem travar o ato.
const AVISO_DE_RISCO =
  ' [Achado de risco, não de erro de fato: resolva com a menor edição de prosa neste capítulo que desfaça o problema apontado, ' +
  'sem inventar fato novo. Se a sugestão não for edição de prosa deste capítulo (registrar no plano, mexer em outro capítulo), ' +
  'devolva blocker com o motivo.]'

/**
 * A frase (ou frases) do capítulo onde o trecho do achado está: é o que a consulta dos fatos de outros capítulos usa. O
 * parágrafo inteiro dilui a busca; o trecho sozinho é curto demais. Trecho que não se acha no texto vale por si.
 */
export function frasesDoTrecho(texto: string, trecho: string): string {
  const alvo = trecho.trim()
  const i = alvo ? texto.indexOf(alvo) : -1
  if (i < 0) return alvo
  const antes = texto.slice(0, i)
  const inicio = Math.max(antes.search(/[^.!?…\n]*$/u), 0)
  const depois = texto.slice(i + alvo.length)
  const fim = depois.search(/[.!?…\n]/u)
  return texto.slice(inicio, fim < 0 ? texto.length : i + alvo.length + fim + 1).trim()
}

function idDoAchado(ato: string, volta: number | string, a: AchadoDeAto): string {
  return `ATO-${ato}-v${volta}-${String(a.indice).padStart(2, '0')}`
}

function paraAchadosDoAuditor(ato: string, volta: number | string, achados: readonly AchadoDeAto[]): Achado[] {
  return achados.map((a) => ({
    id: idDoAchado(ato, volta, a),
    severity: 'required',
    basis: 'initial',
    evidence: { kind: 'candidate', quote: a.trecho },
    issue: a.problema,
    instruction: (a.sugestao || a.problema) + (a.gravidade === 'risco' ? AVISO_DE_RISCO : ''),
  }))
}

export async function aplicarErrosDeAto(args: {
  step: StepToolsBasico
  sessaoId: string
  inngestRunId: string
  livro: string
  ato: string
  volta: number
  /**
   * Marca que separa uma segunda aplicação na mesma volta (o segundo leitor, `-sl`): entra nos ids de step, de recibo, de
   * dossiê e de arquivo, para a aplicação do segundo leitor não repetir nem reaproveitar a do revisor de ato.
   */
  rotulo?: string
  grupos: Array<{ capitulo: string; achados: AchadoDeAto[] }>
}): Promise<ResultadoAplicacaoDeAto> {
  const { step, sessaoId, inngestRunId, livro, ato, grupos } = args
  // `volta` é o número da volta mais o rótulo, só para compor chaves; `rodadaDaVolta` é o número puro do recibo.
  const rodadaDaVolta = args.volta
  const volta = `${args.volta}${args.rotulo ?? ''}`
  const errosEncontrados = grupos.reduce((soma, g) => soma + g.achados.filter((a) => a.gravidade === 'erro').length, 0)
  if (!grupos.length) {
    return { errosEncontrados: 0, errosAplicados: 0, capitulosCorrigidos: [], pendencias: [], riscosAplicados: 0, riscosNaoAplicados: [], avisos: [] }
  }

  let errosAplicados = 0
  let riscosAplicados = 0
  const riscosNaoAplicados: AchadoDeAto[] = []
  const capitulosCorrigidos: CapituloCorrigidoDeAto[] = []
  const pendencias: PendenciaDeAplicacao[] = []
  const avisos: string[] = []

  for (const grupo of grupos) {
    const { capitulo, achados } = grupo
    // O dossiê fica em `plot_dossies`, fora do estado do Inngest, como no capítulo (achado 5a da primeira auditoria): o
    // step devolve só o resto. Segunda auditoria contra o Bun, achado 3a: aqui ele ainda voltava inteiro no step.
    const chaveDoDossie = `${sessaoId}:ato:v${volta}:${capitulo}`
    const memorizado = await step.run(`preparo-aplicacao-v${volta}-${capitulo}`, async () => {
      const { capitulo: cap } = await lerDefinicao(livro, capitulo)
      const textoOriginal = await lerTexto(livro, cap.outputPath)
      const dossie = await montarDossie(livro, capitulo)
      // O que os outros capítulos já escreveram sobre os trechos que a correção vai mexer, para ela não trocar um fato
      // estabelecido (o objeto que muda de lugar) por outro inventado. Vai no dossiê do revisor e do auditor.
      const outros = (await lerAceitos(livro)).filter((a) => a.capitulo !== capitulo)
      const fatos = await secaoDeFatosDosTrechos(clienteDoBanco(), {
        livro,
        outros,
        trechos: achados.map((a) => ({ titulo: `Trecho "${a.trecho}"`, texto: frasesDoTrecho(textoOriginal, a.trecho) })),
      })
      const textoDoDossie = fatos ? `${dossie.texto}\n\n${fatos}` : dossie.texto
      await gravarDossieDaRun(chaveDoDossie, { dossie: textoDoDossie, aceitos: dossie.aceitos })
      // A continuidade já aceita do capítulo: a reauditoria não pode zerar os fatos ou fios dela (validacao.ts).
      const aceita = (await lerContinuidade(livro)).find((c) => c.chapterId === capitulo)
      return {
        textoOriginal,
        faixa: dossie.faixa,
        ordem: dossie.ordem,
        sceneIds: dossie.sceneIds,
        ...(aceita ? { continuidadeAceita: aceita.continuity } : {}),
        ...(aceita?.registradoPor ? { registradoPor: aceita.registradoPor } : {}),
      }
    })
    // Run antiga, de antes da mudança, com o dossiê inteiro no step memorizado: continua lendo dele.
    const antigo = (memorizado as { dossie?: Dossie }).dossie
    const preparo = antigo
      ? { ...memorizado, faixa: antigo.faixa, ordem: antigo.ordem, sceneIds: antigo.sceneIds }
      : memorizado
    const guardado = antigo ? { dossie: antigo.texto, aceitos: antigo.aceitos } : await lerDossieDaRun(chaveDoDossie)
    if (!guardado) throw new Error(`Dossiê da aplicação de ato ausente em plot_dossies: ${chaveDoDossie}`)
    const dossie = guardado.dossie
    const idioma = idiomaDoDossie(dossie)
    const baseFormal = configBaseFormalDoDossie(dossie)

    const iniciais = paraAchadosDoAuditor(ato, volta, achados)
    let required: Achado[] = iniciais
    let textoAtual = preparo.textoOriginal
    let baseAuditada = preparo.textoOriginal
    let parecerFinal: Parecer | undefined
    let continuidadeAnterior = preparo.continuidadeAceita
    // Quem registrou a continuidade anterior, para o aviso de item que sumiu: a do aceite na rodada 1, a do auditor depois.
    const aceitaRegistradaPor = quemRegistrouOAceite(preparo.registradoPor)
    let anteriorRegistradaPor = aceitaRegistradaPor
    const pendenciasCap: PendenciaDeAplicacao[] = []
    // Ids dos achados iniciais que o revisor resolveu em alguma rodada: o que sobra, se for `risco`, não foi aplicado.
    const resolvidosAlgumaVez = new Set<string>()
    const errosDoGrupo = achados.filter((a) => a.gravidade === 'erro')
    const riscosDoGrupo = achados.filter((a) => a.gravidade === 'risco')
    let promovido = false

    for (let rodada = 1; rodada <= TETO_RODADAS_APLICACAO; rodada++) {
      let textoEditado = textoAtual
      const resolvidos = new Set<string>()
      const motivos = new Map<string, string>()
      let pendentes = required.map((a) => a.id)
      let descartes: string[] = []

      for (let tentativa = 1; tentativa <= 2 && pendentes.length; tentativa++) {
        const achadosPendentes = required.filter((a) => pendentes.includes(a.id))
        const { valor: revisao } = await chamarEstruturadoInngest({
          step,
          sessaoId,
          inngestRunId,
          livro,
          tipo: 'revisao-de-ato',
          identidade: {
            run: sessaoId,
            step: `aplicar-v${volta}-${capitulo}`,
            efeito: `aplicar-ato:${ato}:v${volta}:${capitulo}:r${rodada}:t${tentativa}`,
            rodada,
            papel: 'revisor',
          },
          stepId: `aplicar-v${volta}-${capitulo}-r${rodada}-t${tentativa}`,
          prompt: pedidoRevisor({
            dossie,
            candidato: textoEditado,
            achados: achadosPendentes,
            ids: pendentes,
            minimoDaFaixa: preparo.faixa.min,
            tentativa,
            descartes,
          }),
          schema: revisaoSchema,
        })

        // Sem piso do mínimo (segunda auditoria contra o Bun, achado 3c): no Bun a extensão da revisão era só aviso
        // confere o mínimo na promoção e o registra como aviso.
        const resultado = aplicarRevisaoPura(revisao, textoEditado, pendentes, preparo.faixa.min, { idioma, baseFormal })
        const bloqueios = revisao.blockers.map((b) => ({ id: b.split(':', 1)[0]!, motivo: b.slice(b.indexOf(':') + 1).trim() }))
        for (const { id, motivo } of bloqueios) if (pendentes.includes(id) && motivo) motivos.set(id, `bloqueio do revisor: ${motivo}`)
        descartes = resultado.descartadas.map((d) => `${d.findingId}: ${d.motivo}`)
        // Base formal nas linhas que o lote mudou, como o Bun na entrega da revisão (preconferirProsa com a base,
        // Segunda auditoria, achado 3b: a correção de ato era promovida sem essa conferência.
        const formais = resultado.aplicadas.length ? conferirBaseFormal(resultado.texto, idioma, textoEditado, baseFormal) : []
        if (!formais.length) {
          textoEditado = resultado.texto
          for (const a of resultado.aplicadas) {
            resolvidos.add(a.findingId)
            resolvidosAlgumaVez.add(a.findingId)
          }
          pendentes = resultado.pendentesObrigatorios.filter((id) => !resolvidos.has(id))
        } else {
          const motivo = 'o lote violou a base formal nas linhas que mudou e foi recusado inteiro'
          descartes = [
            ...descartes,
            ...resultado.aplicadas.map((a) => `${a.findingId}: ${motivo}`),
            `Violações no texto que o lote produziria:\n${listaDeOcorrencias(formais)}`,
          ]
          for (const a of resultado.aplicadas) motivos.set(a.findingId, `${motivo}: ${listaDeOcorrencias(formais)}`)
          pendentes = pendentes.filter((id) => !revisao.blockers.some((b) => b.startsWith(`${id}:`) && b.slice(id.length + 1).trim()))
        }
        for (const d of resultado.descartadas) if (!resolvidos.has(d.findingId)) motivos.set(d.findingId, d.motivo)
      }

      if (textoEditado === textoAtual) {
        for (const a of required) {
          if (!resolvidos.has(a.id)) {
            pendenciasCap.push({
              capitulo,
              id: a.id,
              problema: a.issue,
              trecho: trechoDoAchado(a),
              motivo: motivos.get(a.id) ?? 'o revisor não alterou o manuscrito',
            })
          }
        }
        break
      }

      const trechos = vincularFindingsAosTrechos(
        buildChangedSpans(baseAuditada, textoEditado),
        required,
        baseAuditada,
        textoEditado,
      )
      const acumulada = acumularContinuidade(guardado.aceitos, { antesDaOrdem: preparo.ordem })

      const { valor: parecerDoAuditor } = await chamarEstruturadoInngest({
        step,
        sessaoId,
        inngestRunId,
        livro,
        tipo: 'revisao-de-ato',
        identidade: {
          run: sessaoId,
          step: `reauditar-ato-v${volta}-${capitulo}`,
          efeito: `reauditar-ato:${ato}:v${volta}:${capitulo}:r${rodada}`,
          rodada,
          papel: 'auditor',
        },
        stepId: `reauditar-ato-v${volta}-${capitulo}-r${rodada}`,
        prompt: pedidoAuditor(dossie, textoEditado, required, trechos, { base: baseAuditada, continuidadeAnterior }),
        schema: parecerSchema,
        conferir: (valor) =>
          validarParecer({
            parecer: valor,
            capitulo,
            candidato: textoEditado,
            dossie,
            acumulada,
            base: baseAuditada,
            trechos,
            cenas: preparo.sceneIds,
            requiredAnteriores: required.map((a) => a.id),
            continuidadeAnterior,
            anteriorRegistradaPor,
          }),
      })
      // Reauditoria confere: required novo fora das linhas alteradas vira optional (livro/validacao.ts).
      const { parecer } = rebaixarNovosForaDosTrechos(parecerDoAuditor, true)

      continuidadeAnterior = parecer.continuity
      anteriorRegistradaPor = AUDITORIA_ANTERIOR
      textoAtual = textoEditado
      baseAuditada = textoEditado

      const requiredRestantes = parecer.findings.filter((a) => a.severity === 'required')
      if (parecer.verdict === 'pass' && !requiredRestantes.length) {
        parecerFinal = parecer
        break
      }
      if (parecer.verdict === 'blocked' || rodada === TETO_RODADAS_APLICACAO) {
        const motivo =
          parecer.verdict === 'blocked'
            ? 'o auditor bloqueou a correção (impasse estrutural)'
            : `ainda pendente após ${TETO_RODADAS_APLICACAO} rodadas de revisão na aplicação de ato`
        for (const a of requiredRestantes.length ? requiredRestantes : required) {
          pendenciasCap.push({
            capitulo,
            id: a.id,
            problema: a.issue,
            trecho: trechoDoAchado(a),
            motivo,
          })
        }
        break
      }

      required = requiredRestantes
    }

    // Guarda final antes de promover: a base formal nas linhas que a correção mudou desde o texto aceito (achado 3b).
    const formaisFinais = parecerFinal ? conferirBaseFormal(textoAtual, idioma, preparo.textoOriginal, baseFormal) : []
    if (parecerFinal && formaisFinais.length) {
      for (const a of iniciais) {
        pendenciasCap.push({ capitulo, id: a.id, problema: a.issue, trecho: trechoDoAchado(a), motivo: `base formal violada nas linhas corrigidas: ${listaDeOcorrencias(formaisFinais)}` })
      }
      parecerFinal = undefined
    }

    if (parecerFinal) {
      // O mesmo registrador do aceite do capítulo: o texto corrigido é regravado, e a continuidade dele com ele. A já
      // aceita do capítulo entra como rodada anterior, para o registrador manter os IDs que capítulos seguintes usam.
      const registro = await registrarContinuidade({
        step,
        sessaoId,
        inngestRunId,
        livro,
        tipo: 'revisao-de-ato',
        capitulo,
        sufixo: `-ato-v${volta}-${capitulo}`,
        rodada: rodadaDaVolta,
        dossie,
        texto: textoAtual,
        aceitos: guardado.aceitos,
        ordem: preparo.ordem,
        doAuditor: parecerFinal.continuity,
        ...(preparo.continuidadeAceita ? { continuidadeAnterior: preparo.continuidadeAceita, anteriorRegistradaPor: aceitaRegistradaPor } : {}),
      })
      if (registro.aviso) avisos.push(registro.aviso)
      const gravado = await step.run(`gravar-aplicacao-v${volta}-${capitulo}`, async () => {
        await exigirDonaAtiva(sessaoId, livro, 'revisao-de-ato', inngestRunId)
        const arquivoParecer = await gravarParecerAplicacaoAto(livro, ato, capitulo, volta, parecerFinal)
        try {
          // Se a promoção falha (continuidade global quebrada), o fatos-novos.md volta ao que era: nada dele fica fora do commit.
          const { commit, arquivo } = await promoverComFatosNovos(livro, capitulo, registro.continuidade, (fatosNovos) =>
            promoverCorrecaoDeAto(
              livro,
              ato,
              capitulo,
              textoAtual,
              registro.continuidade,
              fatosNovos ? [arquivoParecer, fatosNovos] : [arquivoParecer],
              registro.origem,
            ),
          )
          return { ok: true as const, commit, arquivo }
        } catch (erro) {
          return { ok: false as const, motivo: erro instanceof Error ? erro.message : String(erro) }
        }
      })

      if (gravado.ok) {
        promovido = true
        const palavras = contarPalavras(textoAtual)
        if (palavras < preparo.faixa.min && contarPalavras(preparo.textoOriginal) >= preparo.faixa.min) {
          avisos.push(`Capítulo ${capitulo}: a correção de ato deixou o capítulo com ${palavras} palavras, abaixo do mínimo de ${preparo.faixa.min}.`)
        }
        // `erro` conta como aplicado com o capítulo promovido (comportamento de sempre). `risco` só se o revisor o resolveu:
        // o bloqueado, num capítulo que foi promovido por causa de outros achados, vai ao autor.
        const riscosResolvidos = riscosDoGrupo.filter((a) => resolvidosAlgumaVez.has(idDoAchado(ato, volta, a)))
        errosAplicados += errosDoGrupo.length
        riscosAplicados += riscosResolvidos.length
        for (const r of riscosDoGrupo) if (!riscosResolvidos.includes(r)) riscosNaoAplicados.push(r)
        capitulosCorrigidos.push({
          capitulo,
          commit: gravado.commit,
          arquivo: gravado.arquivo,
          errosResolvidos: errosDoGrupo.length + riscosResolvidos.length,
        })
      } else {
        for (const a of iniciais) {
          pendenciasCap.push({
            capitulo,
            id: a.id,
            problema: a.issue,
            trecho: trechoDoAchado(a),
            motivo: gravado.motivo,
          })
        }
      }
    }

    // Pendência bloqueante é só de `erro`. O `risco` que ficou de fora (sem edição, reauditoria que não fechou, promoção que
    // falhou) vira lista própria para o relatório do autor, em vez de segurar o ato.
    // As pendências da reauditoria podem ter id novo do auditor; só as dos riscos iniciais saem da lista bloqueante.
    const idsDeRisco = new Set(riscosDoGrupo.map((a) => idDoAchado(ato, volta, a)))
    if (!promovido) riscosNaoAplicados.push(...riscosDoGrupo)
    // Grupo só de risco: nada do que sobrou bloqueia, nem o id novo que o auditor devolveu na reauditoria.
    if (errosDoGrupo.length) pendencias.push(...pendenciasCap.filter((p) => !idsDeRisco.has(p.id)))
  }

  return { errosEncontrados, errosAplicados, capitulosCorrigidos, pendencias, riscosAplicados, riscosNaoAplicados, avisos }
}
