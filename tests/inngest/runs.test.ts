import { afterEach, describe, expect, it } from 'vitest'
import { Hono } from 'hono'
import { avaliarRespostaEstruturada, extrairObjetoJson, PAPEIS } from '../../src/livro/chamada'
import { parecerSchema } from '../../src/livro/parecer'
import { revisaoSchema } from '../../src/livro/revisao'
import { criarProtecaoDeOrigem } from '../../src/rotas/protecao-de-origem'
import {
  cancelarRunLocal,
  ConflitoDeLivroError,
  decisaoDoAutorSchema,
  DecisaoRecusadaError,
  ExecucaoInterrompidaError,
  exigirDonaAtiva,
  limparReservasExpiradas,
  listarRunsLocais,
  marcarConcluido,
  marcarEsperandoAutor,
  marcarFalhou,
  obterRunLocal,
  reconciliarReservasComInngest,
  registrarDecisaoDoAutor,
  registrarEventoEnviado,
  reivindicarExecucao,
  reivindicarExecucaoLivro,
  reservarRetomada,
  reservarRun,
  RetomadaRecusadaError,
  reverterDecisaoPorFalhaDeEnvio,
  salvarCheckpoint,
  solicitarPausaLivro,
} from '../../src/inngest/runs'
import { pastaTemp } from '../helpers/tmp'

afterEach(() => {
  delete process.env.PLOT_DADOS_DIR
})

describe('Fase 2 — papéis, extração JSON, proteção de origem e plot_runs', () => {
  it('descritores dos 8 papéis têm timeout de 20 min (45 min na revisão de ato) e instruções preservadas', () => {
    expect(Object.keys(PAPEIS).sort()).toEqual([
      'auditor',
      'auditor-factual',
      'auditor-factual-fallback',
      'auditor-voz',
      'escritor',
      'intimidade',
      'registrador',
      'revisor',
      'revisor-de-ato',
      'revisor-forte',
      'revisor-leve',
      'segundo-leitor-de-ato',
    ])
    expect(PAPEIS['auditor-factual'].modelo.modelId).toBe('claude/sonnet-medium')
    expect(PAPEIS['auditor-factual-fallback'].modelo.modelId).toBe('claude/sonnet-medium')
    expect(PAPEIS['auditor-voz'].modelo.modelId).toBe('claude/opus-medium')
    expect(PAPEIS.registrador.timeoutMs).toBe(20 * 60_000)
    expect(PAPEIS.escritor.timeoutMs).toBe(20 * 60_000)
    expect(PAPEIS.auditor.timeoutMs).toBe(20 * 60_000)
    expect(PAPEIS.revisor.timeoutMs).toBe(20 * 60_000)
    expect(PAPEIS.intimidade.timeoutMs).toBe(20 * 60_000)
    expect(PAPEIS['revisor-de-ato'].timeoutMs).toBe(45 * 60_000)
    expect(PAPEIS.auditor.modelo.modelId).toBe('claude/sonnet-medium')
    expect(PAPEIS.escritor.modelo.modelId).toBe('claude/opus-high')
    expect(PAPEIS['revisor-leve'].modelo.modelId).toBe('claude/opus-medium')
    expect(PAPEIS['revisor-de-ato'].modelo.modelId).toBe('claude/opus-high')
  })

  it('extrai JSON com cerca ```json, texto em volta e chaves fora do bloco, e valida Zod estrito/não-estrito', () => {
    const parecerBase = {
      chapterId: 'P01',
      verdict: 'pass',
      findings: [],
      resolutions: [],
      continuity: { summary: 'ok', facts: [], openThreads: [] },
    }
    const bruto = `Claro {texto}.\n\`\`\`json\n${JSON.stringify({ extra: 1, ...parecerBase })}\n\`\`\`\nFim.`
    expect(extrairObjetoJson(bruto)).toMatchObject({ chapterId: 'P01', verdict: 'pass' })
    expect('valor' in avaliarRespostaEstruturada(bruto, parecerSchema)).toBe(true)

    const revExtra = JSON.stringify({ edicoes: [], blockers: [], comentario: 'extra' })
    const resRev = avaliarRespostaEstruturada(`\`\`\`json\n${revExtra}\n\`\`\``, revisaoSchema)
    expect('erros' in resRev).toBe(true)
  })

  it('proteção de origem na porta 4112 recusa Host, Origin e Content-Type errados', async () => {
    const app = new Hono()
    app.use('/plot/*', criarProtecaoDeOrigem('127.0.0.1:4112'))
    app.all('/plot/*', (c) => c.json({ ok: true }))

    expect((await app.request('/plot/saude', { headers: { host: '127.0.0.1:4112' } })).status).toBe(200)
    expect((await app.request('/plot/saude', { headers: { host: '127.0.0.1:4111' } })).status).toBe(403)
    expect((await app.request('/plot/capitulos', { method: 'POST', headers: { host: '127.0.0.1:4112', origin: 'http://evil.example', 'content-type': 'application/json' }, body: '{}' })).status).toBe(403)
    expect((await app.request('/plot/capitulos', { method: 'POST', headers: { host: '127.0.0.1:4112', 'content-type': 'text/plain' }, body: '{}' })).status).toBe(415)
    expect((await app.request('/plot/capitulos', { method: 'POST', headers: { host: '127.0.0.1:4112', origin: 'http://127.0.0.1:4112', 'content-type': 'application/json' }, body: '{}' })).status).toBe(200)
  })

  it('reserva atômica por (livro, tipo), expiração de órfã, portão 409 de retomada e cancelamento', async () => {
    process.env.PLOT_DADOS_DIR = await pastaTemp('runs-unit')

    // Reserva órfã com TTL curto expira e não trava o livro.
    const orfa = await reservarRun({ tipo: 'capitulo', livro: 'livro-a', capitulo: 'P01', ttlMs: 10 })
    await new Promise((r) => setTimeout(r, 30))
    expect(await limparReservasExpiradas()).toBe(1)
    expect((await obterRunLocal(orfa.sessaoId))?.estado).toBe('expirada')

    // Reserva nova passa e impede segunda reserva simultânea no mesmo (livro, tipo).
    const r1 = await reservarRun({ tipo: 'capitulo', livro: 'livro-a', capitulo: 'P01', ttlMs: 10_000 })
    await expect(reservarRun({ tipo: 'capitulo', livro: 'livro-a', capitulo: 'P02' })).rejects.toBeInstanceOf(ConflitoDeLivroError)
    // Mas outro livro ou outro tipo não colidem.
    const rOutroTipo = await reservarRun({ tipo: 'revisao-de-ato', livro: 'livro-a' })
    expect(rOutroTipo.tipo).toBe('revisao-de-ato')
    await cancelarRunLocal(rOutroTipo.sessaoId)

    // Falha de r1 libera o livro; r2 ocupa o livro; retomar r1 bate no portão 409.
    await reivindicarExecucao(r1.sessaoId, 'inngest-1')
    await marcarFalhou(r1.sessaoId, 'cota esgotada')
    const r2 = await reservarRun({ tipo: 'capitulo', livro: 'livro-a', capitulo: 'P02' })
    await reivindicarExecucao(r2.sessaoId, 'inngest-2')
    await marcarEsperandoAutor(r2.sessaoId, { fase: 'esperando_autor' }, 0)
    await expect(reservarRetomada(r1.sessaoId)).rejects.toBeInstanceOf(ConflitoDeLivroError)

    // Cancelar r2 enquanto espera o autor libera o livro, permitindo retomar r1.
    await cancelarRunLocal(r2.sessaoId)
    expect((await obterRunLocal(r2.sessaoId))?.estado).toBe('cancelado')
    const retomada = await reservarRetomada(r1.sessaoId)
    expect(retomada.estado).toBe('reservada')

    const lista = await listarRunsLocais({ livro: 'livro-a' })
    expect(lista.length).toBeGreaterThanOrEqual(4)
  })

  it('A1/A3: reserva com inngest_event_id não expira pelo relógio, reconcilia só via Inngest, retomada aceita expirada e exigirDonaAtiva bloqueia cancelada', async () => {
    process.env.PLOT_DADOS_DIR = await pastaTemp('runs-aud')

    // 1. Reserva com inngest_event_id vencido NÃO expira em limparReservasExpiradas nem em reivindicarExecucao.
    const comEvento = await reservarRun({ tipo: 'capitulo', livro: 'livro-evt', capitulo: 'P01', ttlMs: 10 })
    await registrarEventoEnviado(comEvento.sessaoId, 'evt-aceito-1')
    await new Promise((r) => setTimeout(r, 30))
    expect(await limparReservasExpiradas()).toBe(0)
    expect((await obterRunLocal(comEvento.sessaoId))?.estado).toBe('reservada')
    const reivindicada = await reivindicarExecucao(comEvento.sessaoId, 'inngest-evt-1')
    expect(reivindicada.estado).toBe('em_execucao')
    await exigirDonaAtiva(comEvento.sessaoId, 'livro-evt', 'capitulo')
    await cancelarRunLocal(comEvento.sessaoId)
    await expect(exigirDonaAtiva(comEvento.sessaoId, 'livro-evt', 'capitulo')).rejects.toBeInstanceOf(ExecucaoInterrompidaError)

    // 2. Reconciliação: reserva com inngest_event_id vencida NÃO expira se Inngest tem run ou falha na consulta;
    // só expira quando Inngest confirma 0 runs (ou só SKIPPED).
    const perdida = await reservarRun({ tipo: 'revisao-de-ato', livro: 'livro-rec', ttlMs: 10 })
    await registrarEventoEnviado(perdida.sessaoId, 'evt-perdido-1')
    await new Promise((r) => setTimeout(r, 30))

    expect(await reconciliarReservasComInngest(async () => undefined)).toBe(0)
    expect(await reconciliarReservasComInngest(async () => [{ status: 'RUNNING' }])).toBe(0)
    expect((await obterRunLocal(perdida.sessaoId))?.estado).toBe('reservada')

    expect(await reconciliarReservasComInngest(async () => [])).toBe(1)
    expect((await obterRunLocal(perdida.sessaoId))?.estado).toBe('expirada')

    // 3. reservarRetomada aceita 'expirada' e 'cancelado'.
    const retExpirada = await reservarRetomada(perdida.sessaoId)
    expect(retExpirada.estado).toBe('reservada')
    await cancelarRunLocal(perdida.sessaoId)
    const retCancelada = await reservarRetomada(perdida.sessaoId)
    expect(retCancelada.estado).toBe('reservada')
  })

  it('nota do autor (4000 chars passa, 4001 recusa), duas runs esperando autor recusadas e corrida de retomada', async () => {
    process.env.PLOT_DADOS_DIR = await pastaTemp('runs-dec-ret')

    expect(decisaoDoAutorSchema.safeParse({ decisao: 'nova-rodada', nota: 'x'.repeat(4000) }).success).toBe(true)
    expect(decisaoDoAutorSchema.safeParse({ decisao: 'nova-rodada', nota: 'x'.repeat(4001) }).success).toBe(false)
    await expect(registrarDecisaoDoAutor('livro-x', { decisao: 'nova-rodada', nota: 'x'.repeat(4001) })).rejects.toThrow(
      /nota ao revisor passa de 4000 caracteres/,
    )
    await expect(registrarDecisaoDoAutor('livro-x', { decisao: 'nova-rodada', nota: 42 })).rejects.toBeInstanceOf(DecisaoRecusadaError)

    // Duas runs falhadas no mesmo livro: retomada simultânea (Promise.all) só deixa uma passar.
    const f1 = await reservarRun({ tipo: 'capitulo', livro: 'livro-corrida', capitulo: 'P01' })
    await marcarFalhou(f1.sessaoId, 'erro 1')
    const f2 = await reservarRun({ tipo: 'capitulo', livro: 'livro-corrida', capitulo: 'P02' })
    await marcarFalhou(f2.sessaoId, 'erro 2')
    const resultados = await Promise.allSettled([reservarRetomada(f1.sessaoId), reservarRetomada(f2.sessaoId)])
    const ok = resultados.filter((r) => r.status === 'fulfilled')
    const conflito = resultados.filter((r): r is PromiseRejectedResult => r.status === 'rejected')
    expect(ok).toHaveLength(1)
    expect(conflito).toHaveLength(1)
    expect(conflito[0]!.reason).toBeInstanceOf(ConflitoDeLivroError)

    // O índice único parcial impede duas runs esperando o autor no mesmo (livro, tipo).
    const { clienteDoBanco } = await import('../../src/banco')
    const agora = new Date().toISOString()
    await clienteDoBanco().execute({
      sql: `INSERT INTO plot_runs (sessao_id, tipo, livro, capitulo, ciclo, alvo, teto, estado, criado_em, atualizado_em)
            VALUES ('dup-a', 'capitulo', 'livro-dup', 'P01', 0, 0, 0, 'esperando_autor', ?, ?)`,
      args: [agora, agora],
    })
    await expect(
      clienteDoBanco().execute({
        sql: `INSERT INTO plot_runs (sessao_id, tipo, livro, capitulo, ciclo, alvo, teto, estado, criado_em, atualizado_em)
              VALUES ('dup-b', 'capitulo', 'livro-dup', 'P02', 0, 0, 0, 'esperando_autor', ?, ?)`,
        args: [agora, agora],
      }),
    ).rejects.toThrow(/UNIQUE constraint failed/)
  })

  it('decisão do autor tira invocadoPorLivro do payload, para a continuação avisar a esteira (beta, P07)', async () => {
    process.env.PLOT_DADOS_DIR = await pastaTemp('runs-dec-livro')
    const r = await reservarRun({ tipo: 'capitulo', livro: 'livro-esteira', capitulo: 'P07' })
    await reivindicarExecucao(r.sessaoId, 'inngest-esteira')
    await marcarEsperandoAutor(
      r.sessaoId,
      { livro: 'livro-esteira', capitulo: 'P07', fase: 'esperando_autor', invocadoPorLivro: true, livroSessaoId: 'livro-run' },
      0,
    )
    await registrarDecisaoDoAutor('livro-esteira', { decisao: 'nova-rodada', nota: 'desenvolva a cena' })
    const depois = await obterRunLocal(r.sessaoId)
    expect(depois?.payload?.fase).toBe('decisao')
    expect(depois?.payload).not.toHaveProperty('invocadoPorLivro')
    expect(depois?.payload?.livroSessaoId).toBe('livro-run')
  })

  it('Auditoria 3 (item 3b): transação em registrarDecisaoDoAutor, cancelar fase decisao e reverterDecisaoPorFalhaDeEnvio condicional', async () => {
    process.env.PLOT_DADOS_DIR = await pastaTemp('runs-dec-tx')
    const { clienteDoBanco } = await import('../../src/banco')
    const { lerDecisao } = await import('../../src/inngest/espera-decisao')

    // 1. Falha de envio + cancelamento concorrente: cancelar em fase 'decisao' limpa plot_decisoes e restaura payload.fase='esperando_autor';
    // reverterDecisaoPorFalhaDeEnvio não sobrescreve 'cancelado' nem deixa a run sem saída.
    const r1 = await reservarRun({ tipo: 'capitulo', livro: 'livro-tx-1', capitulo: 'P01' })
    await reivindicarExecucao(r1.sessaoId, 'inngest-tx-1')
    const payloadEspera = { livro: 'livro-tx-1', capitulo: 'P01', fase: 'esperando_autor', espera: { veredito: 'pass' } }
    await marcarEsperandoAutor(r1.sessaoId, payloadEspera, 0)

    const registrada = await registrarDecisaoDoAutor('livro-tx-1', { decisao: 'aceitar' })
    expect(await lerDecisao(r1.sessaoId, 0)).toMatchObject({ decisao: 'aceitar' })

    // Cancelamento concorrente antes de reverterDecisaoPorFalhaDeEnvio:
    await cancelarRunLocal(r1.sessaoId)
    expect(await lerDecisao(r1.sessaoId, 0)).toBeUndefined()
    const aposCancel = await obterRunLocal(r1.sessaoId)
    expect(aposCancel?.estado).toBe('cancelado')
    expect(aposCancel?.payload?.fase).toBe('esperando_autor')

    // Agora chega a reversão tardia por falha de envio: NÃO pode voltar o estado de 'cancelado' para 'esperando_autor'.
    await reverterDecisaoPorFalhaDeEnvio(registrada)
    const aposReverter = await obterRunLocal(r1.sessaoId)
    expect(aposReverter?.estado).toBe('cancelado')
    expect(aposReverter?.payload?.fase).toBe('esperando_autor')

    // 2. Falha de envio sem cancelamento concorrente reverte plot_runs e apaga plot_decisoes juntos.
    const r2 = await reservarRun({ tipo: 'capitulo', livro: 'livro-tx-2', capitulo: 'P01' })
    await reivindicarExecucao(r2.sessaoId, 'inngest-tx-2')
    await marcarEsperandoAutor(r2.sessaoId, { livro: 'livro-tx-2', capitulo: 'P01', fase: 'esperando_autor' }, 0)
    const reg2 = await registrarDecisaoDoAutor('livro-tx-2', { decisao: 'descartar' })
    await reverterDecisaoPorFalhaDeEnvio(reg2)
    expect((await obterRunLocal(r2.sessaoId))?.estado).toBe('esperando_autor')
    expect((await obterRunLocal(r2.sessaoId))?.payload?.fase).toBe('esperando_autor')
    expect(await lerDecisao(r2.sessaoId, 0)).toBeUndefined()

    // 3. Reverter condicional: se outra run mudou plot_runs (não está mais em_execucao) e existe decisão no ciclo,
    // reverterDecisaoPorFalhaDeEnvio NÃO apaga a decisão órfã sem atualizar a run.
    await registrarDecisaoDoAutor('livro-tx-2', { decisao: 'aceitar' })
    await clienteDoBanco().execute({
      sql: `UPDATE plot_runs SET estado = 'concluido' WHERE sessao_id = ?`,
      args: [r2.sessaoId],
    })
    await reverterDecisaoPorFalhaDeEnvio({
      sessaoId: r2.sessaoId,
      livro: 'livro-tx-2',
      capitulo: 'P01',
      ciclo: 0,
      decisao: 'aceitar',
    })
    expect(await lerDecisao(r2.sessaoId, 0)).toMatchObject({ decisao: 'aceitar' })
  })

  it('Auditoria 3 (item 5): guardas de posse conferem inngest_run_id e onFailure de run velha não derruba run nova', async () => {
    process.env.PLOT_DADOS_DIR = await pastaTemp('runs-posse')

    const r = await reservarRun({ tipo: 'capitulo', livro: 'livro-posse', capitulo: 'P01' })
    await reivindicarExecucao(r.sessaoId, 'run-velha')
    await cancelarRunLocal(r.sessaoId)
    await reservarRetomada(r.sessaoId)
    await reivindicarExecucao(r.sessaoId, 'run-nova')

    // Run velha ('run-velha') não pode reivindicar, passar da guarda, gravar checkpoint, esperar, concluir nem falhar a run nova.
    await expect(reivindicarExecucao(r.sessaoId, 'run-velha')).rejects.toBeInstanceOf(ExecucaoInterrompidaError)
    await expect((exigirDonaAtiva as any)(r.sessaoId, 'livro-posse', 'capitulo', 'run-velha')).rejects.toBeInstanceOf(
      ExecucaoInterrompidaError,
    )
    await expect((salvarCheckpoint as any)(r.sessaoId, { fase: 'escrita' }, { inngestRunId: 'run-velha' })).rejects.toBeInstanceOf(
      ExecucaoInterrompidaError,
    )
    await expect(
      (marcarEsperandoAutor as any)(r.sessaoId, { fase: 'esperando_autor' }, 0, 'run-velha'),
    ).rejects.toBeInstanceOf(ExecucaoInterrompidaError)
    await expect(
      (marcarConcluido as any)(r.sessaoId, 'concluido', { fase: 'concluido' }, 'run-velha'),
    ).rejects.toBeInstanceOf(ExecucaoInterrompidaError)

    await (marcarFalhou as any)(r.sessaoId, 'falha tardia da run velha', 'run-velha')
    const estadoAtual = await obterRunLocal(r.sessaoId)
    expect(estadoAtual?.estado).toBe('em_execucao')
    expect(estadoAtual?.inngestRunId).toBe('run-nova')

    // Run nova ('run-nova') segue normalmente.
    await (exigirDonaAtiva as any)(r.sessaoId, 'livro-posse', 'capitulo', 'run-nova')
    await (salvarCheckpoint as any)(r.sessaoId, { fase: 'ciclo' }, { inngestRunId: 'run-nova' })
    await (marcarConcluido as any)(r.sessaoId, 'concluido', { fase: 'concluido' }, 'run-nova')
    expect((await obterRunLocal(r.sessaoId))?.estado).toBe('concluido')
  })

  it('Fase 2 (correção da Fase 1): retomar e concluir limpa payload.erro de falha anterior', async () => {
    process.env.PLOT_DADOS_DIR = await pastaTemp('runs-limpa-erro')

    const r = await reservarRun({ tipo: 'capitulo', livro: 'livro-erro', capitulo: 'P01', payload: { fase: 'escrita' } })
    await reivindicarExecucao(r.sessaoId, 'run-falha')
    await marcarFalhou(r.sessaoId, 'cota esgotada na tentativa 1', 'run-falha')
    expect((await obterRunLocal(r.sessaoId))?.payload?.erro).toBe('cota esgotada na tentativa 1')

    await reservarRetomada(r.sessaoId)
    const retomada = await reivindicarExecucao(r.sessaoId, 'run-sucesso')
    expect(retomada.payload?.erro).toBeUndefined()

    await marcarConcluido(r.sessaoId, 'concluido', { ...(retomada.payload ?? {}), fase: 'concluido', erro: 'resquicio' }, 'run-sucesso')
    const final = await obterRunLocal(r.sessaoId)
    expect(final?.estado).toBe('concluido')
    expect(final?.payload?.erro).toBeUndefined()
  })

  it('Fase 3: exclusão mútua entre livro e avulso, retomada bloqueada com capítulo esperando, e retomada cancela sub-run de revisão esperando', async () => {
    process.env.PLOT_DADOS_DIR = await pastaTemp('runs-livro-f3')

    // 1. Esteira de livro ativa bloqueia avulso, mas aceita sub-run vinculada por livroSessaoId.
    const rLivro = await reservarRun({ tipo: 'livro', livro: 'livro-mutuo', payload: { fase: 'executando' } })
    await reivindicarExecucaoLivro(rLivro.sessaoId, 'run-l1')
    await expect(reservarRun({ tipo: 'capitulo', livro: 'livro-mutuo', capitulo: 'P01' })).rejects.toBeInstanceOf(
      ConflitoDeLivroError,
    )
    const subCap = await reservarRun({
      tipo: 'capitulo',
      livro: 'livro-mutuo',
      capitulo: 'P01',
      livroSessaoId: rLivro.sessaoId,
      payload: { livroSessaoId: rLivro.sessaoId },
    })
    await reivindicarExecucao(subCap.sessaoId, 'run-c1')
    await marcarEsperandoAutor(subCap.sessaoId, { fase: 'esperando_autor', livroSessaoId: rLivro.sessaoId }, 0, 'run-c1')
    await marcarEsperandoAutor(
      rLivro.sessaoId,
      { fase: 'esperando_autor', subrunAtivaId: subCap.sessaoId, subrunTipo: 'capitulo', subrunAlvo: 'P01' },
      0,
      'run-l1',
    )

    // 2. Enquanto sub-run de capítulo está em esperando_autor, retomar livro é recusado (exige POST /plot/decidir).
    await expect(reservarRetomada(rLivro.sessaoId)).rejects.toBeInstanceOf(RetomadaRecusadaError)

    // Cancela livro e testa o contrário: avulso ativo bloqueia iniciar livro.
    await cancelarRunLocal(rLivro.sessaoId)
    await cancelarRunLocal(subCap.sessaoId)
    const avulso = await reservarRun({ tipo: 'capitulo', livro: 'livro-avulso', capitulo: 'P01' })
    await expect(reservarRun({ tipo: 'livro', livro: 'livro-avulso' })).rejects.toBeInstanceOf(ConflitoDeLivroError)
    await cancelarRunLocal(avulso.sessaoId)

    // 3. Livro em esperando_autor por revisão de ato travada pode ser retomado e cancela a sub-run de revisão esperando.
    const rLivro2 = await reservarRun({ tipo: 'livro', livro: 'livro-rev-espera', payload: { fase: 'executando' } })
    await reivindicarExecucaoLivro(rLivro2.sessaoId, 'run-l2')
    const subAto = await reservarRun({
      tipo: 'revisao-de-ato',
      livro: 'livro-rev-espera',
      livroSessaoId: rLivro2.sessaoId,
      payload: { ato: 'ato1', livroSessaoId: rLivro2.sessaoId },
    })
    await reivindicarExecucao(subAto.sessaoId, 'run-a1')
    await marcarEsperandoAutor(subAto.sessaoId, { fase: 'esperando_autor', ato: 'ato1', livroSessaoId: rLivro2.sessaoId }, 0, 'run-a1')
    await marcarEsperandoAutor(
      rLivro2.sessaoId,
      { fase: 'esperando_autor', subrunAtivaId: subAto.sessaoId, subrunTipo: 'revisao-de-ato', subrunAlvo: 'ato1' },
      0,
      'run-l2',
    )

    const retomada = await reservarRetomada(rLivro2.sessaoId)
    expect(retomada.estado).toBe('reservada')
    expect(retomada.payload?.subrunAtivaId).toBeUndefined()
    expect((await obterRunLocal(subAto.sessaoId))?.estado).toBe('cancelado')

    // 4. Pausar e retornar via cancelarRunLocal traz subrunAtivaId quando definida.
    await reivindicarExecucaoLivro(rLivro2.sessaoId, 'run-l3')
    await salvarCheckpoint(rLivro2.sessaoId, { fase: 'executando', subrunAtivaId: 'sub-x' }, { inngestRunId: 'run-l3' })
    await solicitarPausaLivro('livro-rev-espera')
    expect((await obterRunLocal(rLivro2.sessaoId))?.payload?.pausaSolicitada).toBe(true)
    const cancelada = await cancelarRunLocal(rLivro2.sessaoId)
    expect(cancelada.subrunAtivaId).toBe('sub-x')
  })
})
