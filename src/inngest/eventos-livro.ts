// Eventos do orquestrador da esteira do livro inteiro no Inngest (sem importar capitulo/revisao/livro para evitar ciclo).
import { eventType } from 'inngest'
import { z } from 'zod'

export const eventoAvancarLivro = eventType('plot/livro.avancar', {
  schema: z.object({
    sessaoId: z.string(),
    livro: z.string(),
    origem: z.enum(['inicio', 'retomada', 'subrun-concluida']).optional(),
    subrunId: z.string().optional(),
  }),
})

export const eventoCancelarLivro = eventType('plot/livro.cancelar', {
  schema: z.object({
    sessaoId: z.string(),
    livro: z.string(),
  }),
})

export function montarEventoAvancarLivro(args: {
  livroSessaoId: string
  livro: string
  origem: 'inicio' | 'retomada' | 'subrun-concluida'
  subrunId?: string
}): { name: string; data: Record<string, unknown> } {
  return {
    name: eventoAvancarLivro.name,
    data: {
      sessaoId: args.livroSessaoId,
      livro: args.livro,
      origem: args.origem,
      ...(args.subrunId ? { subrunId: args.subrunId } : {}),
    },
  }
}

export async function notificarEsteiraLivroSePertence(
  step: { sendEvent: (id: string, payload: { name: string; data: Record<string, unknown> }) => Promise<unknown> },
  livroSessaoId: string | undefined,
  livro: string,
  subrunId: string,
  stepId = 'notificar-livro',
): Promise<void> {
  if (!livroSessaoId) return
  await step.sendEvent(
    stepId,
    montarEventoAvancarLivro({
      livroSessaoId,
      livro,
      origem: 'subrun-concluida',
      subrunId,
    }),
  )
}
