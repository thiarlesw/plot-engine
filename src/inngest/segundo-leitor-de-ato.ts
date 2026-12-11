// Segundo leitor do ato (10/12/2026, beta real): depois que o revisor de ato (Claude) termina de aplicar, o agy, de outra família
// de modelo, lê o mesmo ato com as mesmas instruções e o mesmo pedido. No ato 2 do livro de teste ele achou erros de fato que o
// Opus não viu, e o Opus achou moldes que ele não viu; por isso os dois leem.
//
// O segundo leitor é bônus, não portão. Qualquer falha dele (cota, conta, timeout, processo que morre, resposta inválida depois
// do reenvio) vira `estado: 'indisponivel'` com o motivo, e o ato conclui só com o parecer do Claude, sem esperar o autor.
// Só o cancelamento da run e o desligamento do motor sobem: esses não são falha do agy. O agy também não deixa marca em
// `plot_indisponibilidade` (models/agy.ts), para o ato seguinte tentar de novo.
import { RetryAfterError } from 'inngest'
import { chamarTextoBruto, removerCercaExterna } from '../livro/chamada'
import { gravarParecerDeAto, lerTexto, pastaDoLivro } from '../livro/livro'
import {
  agruparAchadosPorCapitulo,
  conferirDimensoes,
  conferirParecerDeAto,
  extrairAchadosDeAto,
  pedidoRevisorDeAto,
  pedidoRevisorDeAtoComErro,
  resumirAchadosNaoAplicados,
  type AchadoDeAto,
  type ArquivoDoPedido,
} from '../livro/parecer-de-ato'
import { invalidarRecibo } from '../recibo'
import { aplicarErrosDeAto, type CapituloCorrigidoDeAto } from './aplicar-revisao-ato'
import { comCancelamentoDaRun, loggerInngest, type StepToolsBasico } from './chamada-estruturada'
import { ehDesligamento, motorEncerrando } from './desligamento'
import { exigirDonaAtiva } from './runs'

export type SegundoLeitorDeAto = {
  estado: 'feito' | 'indisponivel'
  motivo?: string
  arquivo?: string
  commit?: string
  errosEncontrados?: number
  errosAplicados?: number
  riscosAplicados?: number
}

export type ResultadoDoSegundoLeitor = {
  segundoLeitor: SegundoLeitorDeAto
  capitulosCorrigidos: CapituloCorrigidoDeAto[]
  /** O que o segundo leitor apontou e não foi aplicado (`gosto`, `risco`, `erro` que o aplicador não resolveu): vai ao relatório do autor. */
  naoAplicados: AchadoDeAto[]
  avisos: string[]
}

type Tentativa =
  | { ok: true; texto: string; chave: string; erros: string[] }
  | { ok: false; motivo: string }

// Erros que não são falha do agy: cancelamento da run e desligamento do motor sobem, para a run parar ou o step repetir.
const ERROS_QUE_SOBEM = new Set(['ExecucaoInterrompidaError', 'AbortError', 'DesligamentoDoMotorError'])

function deveSubir(erro: unknown): boolean {
  if (ehDesligamento(erro) || motorEncerrando() || erro instanceof RetryAfterError) return true
  return erro instanceof Error && ERROS_QUE_SOBEM.has(erro.name)
}

// Quando o agy sai com código de erro, a mensagem traz a saída inteira, que começa pelo evento `init` (sem motivo nenhum); o
// motivo de verdade vem na linha `AGY_ERROR:` ou no `"error"` do evento `result` (cota: "Individual quota reached", 10/12/2026).
const motivoDe = (erro: unknown) => {
  const texto = erro instanceof Error ? erro.message : String(erro)
  const curto = texto.match(/"short_error"\s*:\s*"((?:[^"\\]|\\.)*)"/)?.[1] ?? texto.match(/"error"\s*:\s*"((?:[^"\\]|\\.)*)"/)?.[1]
  return (curto ?? texto).replace(/\s+/g, ' ').slice(0, 400)
}

function indisponivel(motivo: string): ResultadoDoSegundoLeitor {
  return {
    segundoLeitor: { estado: 'indisponivel', motivo },
    capitulosCorrigidos: [],
    naoAplicados: [],
    avisos: [`Segundo leitor (agy) indisponível: ${motivo}. O ato seguiu só com o parecer do Claude.`],
  }
}

/** O `erro` que o aplicador não resolveu entra no relatório como `risco`: o relatório só guarda risco e gosto (livro/fechamento.ts). */
function comoRisco(a: AchadoDeAto): AchadoDeAto {
  return { ...a, gravidade: 'risco', problema: `[erro apontado pelo segundo leitor e não aplicado] ${a.problema}` }
}

export async function rodarSegundoLeitorDeAto(args: {
  step: StepToolsBasico
  sessaoId: string
  inngestRunId: string
  livro: string
  ato: string
  volta: number
  titulo?: string
  capitulos: Array<ArquivoDoPedido & { id: string }>
  /** Os arquivos de referência do pedido (o mesmo do revisor de ato). */
  referencias: ArquivoDoPedido[]
  idioma?: string
  cartaAnterior?: string
}): Promise<ResultadoDoSegundoLeitor> {
  const { step, sessaoId, inngestRunId, livro, ato, volta, capitulos } = args
  const comum = ato !== 'livro'
  const capitulosValidos = capitulos.map((c) => c.id)
  // O mesmo pedido do revisor de ato; o texto dos capítulos que ele lê é o de agora, já corrigido pela aplicação do Claude.
  const pedido = pedidoRevisorDeAto({
    livro,
    ato,
    ...(args.titulo ? { titulo: args.titulo } : {}),
    capitulos,
    referencias: args.referencias,
    ...(args.idioma ? { idioma: args.idioma } : {}),
    ...(args.cartaAnterior ? { cartaAnterior: args.cartaAnterior } : {}),
  })
  const identidade = { run: sessaoId, step: 'segundo-leitor', efeito: 'segundo-leitor-ato', rodada: 0, papel: 'segundo-leitor-de-ato' as const }
  const opcoes = { providerOptions: { plot: { cwd: pastaDoLivro(livro) } } }

  // Mesma conferência do revisor de ato no modo que aplica: citações, sete dimensões e estrutura dos achados.
  const conferir = (texto: string, textos: readonly string[]) => [
    ...conferirParecerDeAto(texto, textos).erros,
    ...conferirDimensoes(texto).erros,
    ...extrairAchadosDeAto(texto, { capitulosValidos }).errosEstrutura,
  ]

  // Uma chamada paga dentro de step, sem a espera de cota (`passoPago`): sem cota o ato não espera o agy. A falha vira valor
  // do step, e o recibo guarda a resposta paga.
  const tentar = (stepId: string, efeito: string, prompt: string) =>
    step.run(stepId, async (): Promise<Tentativa> => {
      let sinal: AbortSignal | undefined
      try {
        const pago = await comCancelamentoDaRun(sessaoId, livro, 'revisao-de-ato', inngestRunId, async (abortSignal) => {
          sinal = abortSignal
          return chamarTextoBruto(loggerInngest, { ...identidade, efeito }, prompt, { ...opcoes, abortSignal })
        })
        const texto = removerCercaExterna(pago.texto)
        const textos = await Promise.all(capitulos.map((c) => lerTexto(livro, c.caminho)))
        return { ok: true, texto, chave: pago.chave, erros: conferir(texto, textos) }
      } catch (erro) {
        // A CLI morta pelo cancelamento ou pelo desligamento falha com erro comum: o motivo do abort é que diz o que houve.
        if (sinal?.aborted) throw sinal.reason ?? erro
        if (deveSubir(erro)) throw erro
        return { ok: false, motivo: motivoDe(erro) }
      }
    })

  const primeira = await tentar('segundo-leitor', identidade.efeito, pedido)
  if (!primeira.ok) return indisponivel(primeira.motivo)
  let parecer = primeira
  if (primeira.erros.length) {
    await step.run('segundo-leitor:invalidar-1', () => invalidarRecibo(primeira.chave))
    const segunda = await tentar('segundo-leitor:reenvio', `${identidade.efeito}:reenvio`, pedidoRevisorDeAtoComErro(pedido, primeira.erros))
    if (!segunda.ok) return indisponivel(segunda.motivo)
    if (segunda.erros.length) {
      await step.run('segundo-leitor:invalidar-2', () => invalidarRecibo(segunda.chave))
      return indisponivel(`respondeu fora do formato ou com citações inválidas duas vezes. Primeira: ${primeira.erros.slice(0, 3).join(' ')} Segunda: ${segunda.erros.slice(0, 3).join(' ')}`.replace(/\s+/g, ' ').slice(0, 600))
    }
    parecer = segunda
  }

  // Gravar e comitar o parecer em `pareceres/atos/<ato>-segundo-leitor.md`; a carta dele é lida de lá (`cartaDoLivroAteAqui`).
  const gravado = await step.run('segundo-leitor:gravar', async () => {
    try {
      await exigirDonaAtiva(sessaoId, livro, 'revisao-de-ato', inngestRunId)
      const alvo = comum ? `ato ${ato}` : 'livro inteiro'
      return { ok: true as const, ...(await gravarParecerDeAto(livro, ato, parecer.texto, `${alvo}, capítulos ${capitulosValidos[0]} a ${capitulosValidos[capitulosValidos.length - 1]}`, { segundoLeitor: true })) }
    } catch (erro) {
      if (deveSubir(erro)) throw erro
      return { ok: false as const, motivo: `não gravou o parecer: ${motivoDe(erro)}` }
    }
  })
  if (!gravado.ok) return indisponivel(gravado.motivo)

  const { achados } = extrairAchadosDeAto(parecer.texto, { capitulosValidos })
  const gravidades = comum ? (['erro', 'risco'] as const) : (['erro'] as const)
  const grupos = agruparAchadosPorCapitulo(achados, { gravidades, ordemCapitulos: capitulosValidos })
  const errosEncontrados = achados.filter((a) => a.gravidade === 'erro').length
  const sobra = comum ? achados.filter((a) => a.gravidade === 'gosto') : resumirAchadosNaoAplicados(achados)
  const base = { estado: 'feito' as const, arquivo: gravado.arquivo, commit: gravado.commit, errosEncontrados }
  if (!grupos.length) {
    return { segundoLeitor: { ...base, errosAplicados: 0, riscosAplicados: 0 }, capitulosCorrigidos: [], naoAplicados: sobra, avisos: [] }
  }

  // Uma volta só, sem reler. O `erro` que o aplicador não resolve não trava o ato (é bônus): vai ao relatório.
  try {
    const aplicacao = await aplicarErrosDeAto({ step, sessaoId, inngestRunId, livro, ato, volta, rotulo: '-sl', grupos })
    const pendentes = aplicacao.pendencias.map((p) => {
      const original = grupos.flatMap((g) => g.achados).find((a) => a.capitulo === p.capitulo && a.problema === p.problema)
      return comoRisco(original ?? { indice: 0, capitulo: p.capitulo, trecho: p.trecho, problema: p.problema, gravidade: 'erro', sugestao: '' })
    })
    return {
      segundoLeitor: { ...base, errosAplicados: aplicacao.errosAplicados, riscosAplicados: aplicacao.riscosAplicados },
      capitulosCorrigidos: aplicacao.capitulosCorrigidos,
      naoAplicados: [...sobra, ...aplicacao.riscosNaoAplicados, ...pendentes],
      avisos: aplicacao.avisos,
    }
  } catch (erro) {
    if (deveSubir(erro)) throw erro
    // A aplicação caiu no meio: o parecer já está gravado e o que ela não aplicou vai ao relatório, sem derrubar o ato.
    const motivo = `a aplicação dos achados falhou (${motivoDe(erro)}); os achados ficaram no parecer ${gravado.arquivo}`
    return {
      segundoLeitor: { ...base, errosAplicados: 0, riscosAplicados: 0, motivo },
      capitulosCorrigidos: [],
      naoAplicados: [...sobra, ...grupos.flatMap((g) => g.achados).map((a) => (a.gravidade === 'erro' ? comoRisco(a) : a))],
      avisos: [`Segundo leitor (agy): ${motivo}.`],
    }
  }
}
