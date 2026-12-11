// Pedidos (o prompt do usuário) de cada papel. O texto dos papéis em si fica em src/papeis/.
// Conteúdo: o que os prompts dos papéis dizem receber ("dossiê", "candidato", "achados required",
// "âncoras verificadas no pedido", "limites calculados no pedido", "nota do autor").
import { contarPalavras } from './revisao'
import type { Achado, Parecer } from './parecer'
import { conferirBaseFormal, conferirBaseFormalDoDossie, idiomaDoDossie, listaDeOcorrencias, secaoBaseFormal, type OcorrenciaFormal } from './base-formal'
import { formatarContinuidadeCompacta, type ProjecaoDeContinuidade } from './continuidade'
import { pedidoDeTrechosAlterados, type TrechoAlterado } from './trechos'
import { extrairFontesENomesDoDossie, papelDeclaradoNoTitulo, secaoRegistro, secaoTriagemDeVoz, vozDoDossie } from './triagem'
import { secaoExemplosProsa } from './exemplos-prosa'
import { TITULO_CARTA_NO_DOSSIE } from './parecer-de-ato'
import { secaoEcosDeclarados, type EcosDoEscritor } from './ecos-declarados'

// Tamanho como sugestão (decisão do autor, 09/12/2026): o pedido traz "por volta de N palavras", com N acima do que
// se quer (`tamanhoPedidoAoEscritor`, capitulo.ts), para o texto chegar ao mínimo sem expansão; o mínimo é conferido no aceite.
/** Pedido do escritor-agente (Passo 1): o núcleo vai em `dossie.md`; o prompt só aponta os caminhos. */
export const pedidoEscritorAgente = (pasta: string, maximoSugerido?: number) =>
  `# Pasta de trabalho\n\n- Dossiê (núcleo): ${pasta}/dossie.md\n- Índice do livro: ${pasta}/indice.md\n- Arquivo do capítulo: ${pasta}/rascunho.md\n\n# Pedido\n\nLeia o dossiê inteiro; quando faltar um antecedente, siga o índice e leia sob demanda, e use Grep para conferir ecos e repetições entre capítulos. Depois de cada gravação em \`rascunho.md\`, a contagem de palavras do arquivo aparece como lembrete do sistema. Escreva o capítulo completo em \`rascunho.md\` (substituindo o que houver), releia e corrija com Edit contra a VOZ e o plano, e termine com uma mensagem curta. Se um eco for deliberado, declare-o nessa mensagem no bloco \`<!-- ecos [...] -->\`; caso contrário, não escreva o bloco.${maximoSugerido ? ` O planejamento sugere por volta de ${maximoSugerido} palavras para este capítulo.` : ''}`

export const pedidoReescritaAgente = (pasta: string, diagnostico: string, maximoSugerido?: number) =>
  `# Pasta de trabalho\n\n- Dossiê (núcleo): ${pasta}/dossie.md\n- Índice do livro: ${pasta}/indice.md\n- Arquivo do capítulo: ${pasta}/rascunho.md\n\n# Diagnóstico da tentativa anterior (reescrita limpa)\n\n${diagnostico}\n\n# Pedido\n\nReescreva o capítulo completo do zero em \`rascunho.md\` (substituindo o arquivo inteiro), corrigindo todas as falhas do diagnóstico. Depois de cada gravação em \`rascunho.md\`, a contagem de palavras do arquivo aparece como lembrete do sistema. Releia contra a VOZ e o plano antes de terminar com uma mensagem curta.${maximoSugerido ? ` O planejamento sugere por volta de ${maximoSugerido} palavras para este capítulo.` : ''}`

/** Chamada única (prova do Passo 2): mesmo núcleo e mesmo índice inline, sem ferramentas; o capítulo volta na resposta. */
export const pedidoEscritorUnica = (nucleo: string, indice: string, maximoSugerido?: number) =>
  `# Dossiê\n\n${nucleo}\n\n# Índice do livro\n\n${indice}\n\n# Pedido\n\nEscreva o capítulo completo e devolva-o inteiro na resposta, pronto para publicação, depois de reler e corrigir contra a VOZ e o plano. Se um eco for deliberado, declare-o ao final no bloco \`<!-- ecos [...] -->\`; caso contrário, não escreva o bloco.${maximoSugerido ? ` O planejamento sugere por volta de ${maximoSugerido} palavras para este capítulo.` : ''}`

export const pedidoReescritaUnica = (nucleo: string, indice: string, diagnostico: string, maximoSugerido?: number) =>
  `# Dossiê\n\n${nucleo}\n\n# Índice do livro\n\n${indice}\n\n# Diagnóstico da tentativa anterior (reescrita limpa)\n\n${diagnostico}\n\n# Pedido\n\nReescreva o capítulo completo do zero, corrigindo todas as falhas do diagnóstico, e devolva-o inteiro na resposta.${maximoSugerido ? ` O planejamento sugere por volta de ${maximoSugerido} palavras para este capítulo.` : ''}`

export const pedidoExpansaoUnica = (nucleo: string, indice: string, faixa: { min: number; max: number }, aprovado: string, cenas: readonly string[] = []) =>
  `# Dossiê\n\n${nucleo}\n\n# Índice do livro\n\n${indice}\n\n# Capítulo aprovado pelo auditor\n\n${aprovado}\n\n# Pedido\n\n` +
  `O capítulo acima foi aprovado pelo auditor, mas tem ${contarPalavras(aprovado)} palavras pela contagem do motor, abaixo do mínimo de ${faixa.min}: alguma parte do plano foi contada em resumo onde pedia cena. ` +
  (cenas.length ? `Cenas do plano: ${cenas.join(', ')}. Confira uma a uma onde cada uma foi parar na página e desenvolva em cena a que ficou em resumo. ` : '') +
  `Devolva o capítulo completo na resposta, desenvolvendo essas partes em cena, com a ação, a reação e a consequência que o plano pede, na VOZ do livro. O resto do texto aprovado fica como está; mexa nele só o necessário para costurar. Não acrescente descrição, explicação nem resumo para ganhar extensão.`

/** Correção formal em chamada única: devolve o capítulo inteiro corrigido na resposta. */
export const pedidoBaseFormalUnica = (nucleo: string, texto: string, ocorrencias: OcorrenciaFormal[], recusa?: string) =>
  `# Dossiê\n\n${nucleo}\n\n# Capítulo entregue\n\n${texto}\n\n# Base formal violada\n\nO motor achou estas violações da base formal no capítulo entregue:\n${listaDeOcorrencias(ocorrencias)}\n\n` +
  (recusa ? `# Tentativa anterior recusada\n\nO motor não aceitou a tentativa anterior: ${recusa}. As violações acima continuam no capítulo.\n\n` : '') +
  `# Pedido\n\n` +
  `Corrija só essas linhas, na VOZ do livro, sem mexer no resto do capítulo. Entregue somente o capítulo completo, em Markdown.`

/**
 * Capítulo aprovado pelo auditor, mas abaixo do mínimo: o escritor desenvolve o próprio texto aprovado em vez de
 * recomeçar do zero, para não perder as correções das rodadas. O pedido diz a contagem do motor e o mínimo (achado 8
 * da auditoria contra o Bun: sem a contagem, o P02 real parou em 2946 de 3000), mas pede cena, não palavras. O
 * resultado passa por auditoria integral de novo.
 */
export const pedidoExpansaoAgente = (pasta: string, faixa: { min: number; max: number }, aprovado: string, cenas: readonly string[] = []) =>
  `# Pasta de trabalho\n\n- Dossiê (núcleo): ${pasta}/dossie.md\n- Índice do livro: ${pasta}/indice.md\n- Arquivo do capítulo: ${pasta}/rascunho.md\n\n# Pedido\n\n` +
  `O capítulo em \`rascunho.md\` foi aprovado pelo auditor, mas tem ${contarPalavras(aprovado)} palavras pela contagem do motor, abaixo do mínimo de ${faixa.min}: alguma parte do plano foi contada em resumo onde pedia cena. ` +
  (cenas.length ? `Cenas do plano: ${cenas.join(', ')}. Confira uma a uma onde cada uma foi parar na página e desenvolva em cena a que ficou em resumo. ` : '') +
  `Edite \`rascunho.md\` no lugar, desenvolvendo essas partes em cena, com a ação, a reação e a consequência que o plano pede, na VOZ do livro. O resto do texto aprovado fica como está; mexa nele só o necessário para costurar. Não acrescente descrição, explicação nem resumo para ganhar extensão. Termine com uma mensagem curta.`

/** `maximo` é o teto que o motor confere na resposta (`maximoAceitoAutonomo`, capitulo.ts), o mesmo do aceite. */
export const pedidoIntimidade = (dossie: string, candidato: string, maximo: number) =>
  `# Dossiê\n\n${dossieParaEscritor(dossie)}${secaoExemplosProsa(dossie, 'intimidade')}\n\n# Rascunho integral\n\n${candidato}\n\n# Limite de tamanho\n\nO capítulo devolvido não pode ter menos palavras que o rascunho integral e não pode passar de ${maximo} palavras.\n\n# Pedido\n\nDevolva o capítulo completo em Markdown, desenvolvendo somente as cenas íntimas indicadas pelo plano.`

/** Intimidade em modo agente: o capítulo está em `rascunho.md`; ela edita só as cenas íntimas e o motor lê o arquivo depois. */
export const pedidoIntimidadeAgente = (pasta: string, maximo: number) =>
  `# Pasta de trabalho\n\n- Dossiê (núcleo): ${pasta}/dossie.md\n- Índice do livro: ${pasta}/indice.md\n- Arquivo do capítulo: ${pasta}/rascunho.md\n\n# Limite de tamanho\n\nO capítulo não pode ficar com menos palavras do que tem agora nem passar de ${maximo} palavras.\n\n# Pedido\n\nLeia o dossiê e o \`rascunho.md\` inteiro. Com Edit, desenvolva em \`rascunho.md\` somente as cenas íntimas indicadas pelo plano; o resto do arquivo fica como está. Termine com uma mensagem curta.`

export const pedidoIntimidadeAgenteComErro = (pedido: string, erro: string) =>
  `${pedido}\n\n# Erro na tentativa anterior\n\nO motor recusou a tentativa anterior e devolveu o \`rascunho.md\` ao estado em que estava antes dela: ${erro}\n\nEdite de novo, corrigindo isso.`

/**
 * Pré-conferência da base formal (agente): o motor lista as ocorrências e o escritor corrige só essas
 * linhas editando `rascunho.md` no lugar. `recusa` é o motivo por que a tentativa anterior não valeu.
 */
export const pedidoBaseFormalAgente = (pasta: string, ocorrencias: OcorrenciaFormal[], recusa?: string) =>
  `# Base formal violada\n\nO motor achou estas violações da base formal no capítulo em \`${pasta}/rascunho.md\`:\n${listaDeOcorrencias(ocorrencias)}\n\n` +
  (recusa ? `# Tentativa anterior recusada\n\nO motor não aceitou a tentativa anterior: ${recusa}. As violações acima continuam no capítulo.\n\n` : '') +
  `# Pedido\n\n` +
  `Corrija só essas linhas com Edit em \`${pasta}/rascunho.md\`, na VOZ do livro, sem mexer no resto do capítulo. Termine com uma mensagem curta.`

export const pedidoIntimidadeComErro = (pedido: string, erro: string) =>
  `${pedido}\n\n# Erro na resposta anterior\n\nO motor não aceitou a resposta anterior: ${erro}\nResponda novamente com o capítulo completo, corrigindo apenas essa trava.`

/**
 * `anterior` e `trechos` só existem na reauditoria: os achados required da auditoria anterior, a registrar em
 * `resolutions`, e os trechos que a revisão alterou desde o texto auditado (antes e depois, com os findings
 * ligados), que o auditor responde em `changedSpanChecks` (prompt do papel, "Trechos alterados").
 * `extras.base` é o texto auditado antes da revisão: com ela, em pt-BR, entra a conferência de registro (porte do Bun).
 * A triagem de VOZ entra sempre (porte do Bun, plot/voz-auditoria.js). `extras.ecos` são os ecos que o escritor declarou,
 * com a conferência do motor (porte de ecos.js do Bun). As três são pistas, não trava.
 */
export function pedidoAuditor(
  dossie: string,
  candidato: string,
  anterior: Achado[] | undefined,
  trechos: readonly TrechoAlterado[] = [],
  extras: { base?: string; ecos?: EcosDoEscritor; continuidadeAnterior?: Parecer['continuity'] } = {},
): string {
  // Porte do Bun (agents/autonovel-auditor.md:379, entrega.js:218-222): a continuidade da reauditoria é a do texto final
  // inteiro e substitui a anterior; o motor recusa a que zera fatos ou fios que a anterior tinha (validacao.ts).
  const continuidade = extras.continuidadeAnterior
    ? `\n\nContinuidade registrada na auditoria anterior deste capítulo. A sua substitui esta: entregue o delta do capítulo inteiro contra os capítulos aceitos, com os fatos e fios que o candidato ainda estabelece, e não só o que a revisão mudou.\n${JSON.stringify(extras.continuidadeAnterior)}`
    : ''
  const reauditoria = anterior
    ? `\n\n# Auditoria anterior (reauditoria)\n\nReleia o candidato inteiro do começo ao fim, conferindo continuidade, fatos, cronologia, objetos, voz e plano em todo o capítulo — não apenas nos trechos alterados. Na reauditoria, \`required\` novo só nasce de \`regression\` criada pela revisão (ou impasse estrutural \`authority_conflict\`/\`scope\`); falha preexistente fora dos trechos alterados vai como \`optional\` (\`critical_existing\`), sem reabrir mero gosto pessoal.\n\nAchados required da auditoria anterior, a registrar em resolutions:\n${JSON.stringify(anterior)}${continuidade}`
    : ''
  const alterados = trechos.length ? `\n\n${pedidoDeTrechosAlterados(trechos)}` : ''
  // Na reauditoria, só as linhas alteradas desde o texto auditado (porte do Bun, politica.js:3944-4011), no idioma do livro.
  const idioma = idiomaDoDossie(dossie)
  const formal = secaoBaseFormal(conferirBaseFormalDoDossie(candidato, dossie, extras.base))
  const { fontes, nomes } = extrairFontesENomesDoDossie(dossie)
  const triagem = secaoTriagemDeVoz(candidato, fontes, { nomesIgnorados: nomes, idioma }) + secaoRegistro(extras.base, candidato, idioma) + secaoEcosDeclarados(extras.ecos)
  const dossieDoPedido = anterior ? dossieParaReauditoria(dossie) : dossieSemCartaDoLivro(dossie)
  return `# Dossiê\n\n${dossieDoPedido}${secaoExemplosProsa(dossie, 'auditoria')}${reauditoria}${alterados}${formal}${triagem}\n\n# Candidato\n\n${candidato}\n\n# Pedido\n\nAudite o candidato e responda só com o JSON do parecer.`
}

/**
 * Pedido do Especialista A (`# Auditor factual`): prefixo `# Dossiê` idêntico na auditoria e na reauditoria,
 * carregando apenas capítulo, CANON, plano do capítulo, continuidade compacta, memória e último final aceito.
 */
export function pedidoAuditorFactual(
  dossie: string,
  candidato: string,
  anterior: Achado[] | undefined,
  trechos: readonly TrechoAlterado[] = [],
): string {
  const reauditoria = anterior
    ? `\n\n# Auditoria factual anterior (reauditoria)\n\nConfronte o candidato inteiro contra plano, cânone, continuidade, objetos e POV. Falha factual preexistente fora dos trechos alterados (cânone, cronologia, conta/hora, estado de objeto, conhecimento indevido do POV) vai como \`required\` com \`basis: "critical_existing"\`.\n\nAchados factuais required anteriores, a registrar em resolutions:\n${JSON.stringify(anterior)}`
    : ''
  const alterados = trechos.length ? `\n\n${pedidoDeTrechosAlterados(trechos)}` : ''
  const dossieFactual = dossieParaAuditorFactual(dossie)
  return `# Dossiê\n\n${dossieFactual}\n\n# Candidato\n\n${candidato}${reauditoria}${alterados}\n\n# Pedido\n\nAudite exclusivamente a verdade factual, plano, cânone, objetos, cronologia e POV do candidato e responda só com o JSON.`
}

/**
 * Pedido do Especialista B (`# Auditor de voz`): prefixo `# Dossiê` + exemplos imutáveis entre rodadas (~30 KB)
 * para maximizar acerto no cache de prompt do Claude; variáveis (triagem mecânica, base formal, registro, ecos,
 * trechos, achados e candidato) ficam no final.
 */
export function pedidoAuditorVoz(
  dossie: string,
  candidato: string,
  anterior: Achado[] | undefined,
  trechos: readonly TrechoAlterado[] = [],
  extras: { base?: string; ecos?: EcosDoEscritor; apenasRegressao?: boolean } = {},
): string {
  const reauditoria = anterior
    ? extras.apenasRegressao
      ? `\n\n# Reauditoria de regressão de VOZ e forma\n\nA auditoria inicial de VOZ não deixou required abertos. Confira se os trechos alterados abaixo criaram regressão de VOZ, repetição com os vizinhos, quebra de regra de estilo ou violação da base formal. Não reabra gosto fora das linhas tocadas.\n\nresolutions pode ficar [].`
      : `\n\n# Auditoria de voz anterior (reauditoria)\n\nReleia o candidato inteiro do começo ao fim, conferindo VOZ, regras expressas de estilo, anti-IA, ruído óbvio e base formal. Na reauditoria, \`required\` novo só nasce de \`regression\` criada pela revisão (ou impasse \`authority_conflict\`/\`scope\`).\n\nAchados de voz required anteriores, a registrar em resolutions:\n${JSON.stringify(anterior)}`
    : ''
  const alterados = trechos.length ? `\n\n${pedidoDeTrechosAlterados(trechos)}` : ''
  const idioma = idiomaDoDossie(dossie)
  const { fontes, nomes } = extrairFontesENomesDoDossie(dossie)
  const planoCap = planoDoCapituloDoDossie(dossie)
  const formal = secaoBaseFormal(conferirBaseFormalDoDossie(candidato, dossie, extras.base))
  const triagem =
    secaoTriagemDeVoz(candidato, fontes, { nomesIgnorados: nomes, planoDoCapitulo: planoCap, idioma }) +
    secaoRegistro(extras.base, candidato, idioma) +
    secaoEcosDeclarados(extras.ecos)
  const dossieVoz = dossieParaAuditorVoz(dossie)
  return `# Dossiê\n\n${dossieVoz}${secaoExemplosProsa(dossie, 'auditoria')}${formal}${triagem}${reauditoria}${alterados}\n\n# Candidato\n\n${candidato}\n\n# Pedido\n\nAudite exclusivamente VOZ, regras de estilo, anti-IA, ruído óbvio e base formal do candidato e responda só com o JSON.`
}

/** Primeiras palavras de cada parágrafo que aparecem uma única vez no texto: âncoras que o revisor pode copiar. */
export function ancorasVerificadas(texto: string): string[] {
  return texto.split(/\n[ \t]*\n/u).flatMap((paragrafo) => {
    const inicio = paragrafo.trimStart().match(/^(?:\S+[ \t]+){0,5}\S+/u)?.[0]
    if (!inicio) return []
    const posicao = texto.indexOf(inicio)
    return texto.indexOf(inicio, posicao + 1) < 0 ? [inicio] : []
  })
}

/**
 * Contagem que o revisor recebe. A extensão não recusa o lote (no motor anterior, o tamanho era só
 * aviso); o piso do mínimo só vale na correção de ato (`exigirMinimo`), que não passa
 * pelo aceite do capítulo. Mesmas regras de `aplicarRevisaoPura`.
 */
export function limiteDeTamanho(texto: string, minimoDaFaixa: number, exigirMinimo = false): string {
  const palavras = contarPalavras(texto)
  const piso =
    exigirMinimo && palavras >= minimoDaFaixa
      ? ` O resultado não pode ficar abaixo de ${minimoDaFaixa} palavras: o lote que cair abaixo disso é recusado inteiro.`
      : ''
  return `O candidato tem ${palavras} palavras contadas pelo motor; o mínimo do capítulo é ${minimoDaFaixa}.${piso} A extensão não é motivo de correção: mude só o que cada achado pede.`
}

export function pedidoRevisor(args: {
  dossie: string
  candidato: string
  achados: Achado[]
  ids: string[]
  minimoDaFaixa: number
  /** Correção de ato: o piso do mínimo vale (aplicarRevisaoPura com `exigirMinimo`). */
  exigirMinimo?: boolean
  nota?: string
  historico?: string[]
  tentativa: number
  descartes: string[]
}): string {
  const nota = args.nota
    ? `# Nota do autor\n\n${args.nota}\n\nSe a nota não pede nada além do que as edições dos achados já fazem, cubra o AUTOR com "notaCoberta": true, não com blocker.\n\n`
    : ''
  const historico = args.historico?.length
    ? `# Histórico do ciclo de revisão (não desfaça nem repita estes erros)\n\n${args.historico.join('\n')}\n\n`
    : ''
  const feedback = args.descartes.length
    ? `\n\n# Edições descartadas na tentativa anterior\n\n${args.descartes.join('\n')}\nRefaça somente os IDs pendentes a partir do candidato atual.`
    : ''
  const dossieDoRevisor = dossieParaRevisor(args.dossie, args.achados)
  return (
    `# Dossiê\n\n${dossieDoRevisor}${secaoExemplosProsa(args.dossie, 'revisao')}\n\n# Tentativa ${args.tentativa} de 2\n\n` +
    `# Limite de tamanho\n\n${limiteDeTamanho(args.candidato, args.minimoDaFaixa, args.exigirMinimo)}\n\n` +
    `${historico}# Achados required\n\n${JSON.stringify(args.achados)}\n\n` +
    `# Âncoras verificadas no início dos parágrafos\n\n${JSON.stringify(ancorasVerificadas(args.candidato))}\n\n` +
    `${nota}# IDs obrigatórios\n\n${args.ids.join(', ')}\nCubra cada ID inteiro com uma edição ou com um blocker "ID: motivo".\n\n` +
    `# Candidato integral\n\n${args.candidato}${feedback}`
  )
}

// Seções que o `montarDossie` (livro/livro.ts) põe no dossiê, na ordem de topo.
const REGRAS_CABECALHO_DOSSIE: ReadonlyArray<{ texto: string; prefixo?: boolean }> = [
  { texto: '# Capítulo' },
  { texto: '# VOZ' },
  { texto: '# Exemplos de referência da voz' },
  { texto: '# Referências de revisão' },
  { texto: '# CANON' },
  { texto: '# Planejamento do livro: ', prefixo: true },
  { texto: '# Plano: ', prefixo: true },
  { texto: '# Batidas do capítulo: ', prefixo: true },
  { texto: '# CONTINUIDADE aceita até o capítulo anterior' },
  { texto: '# Memória da história preparada para este capítulo' },
  { texto: '# Lembretes (operacionais', prefixo: true },
  { texto: '# Ecos de capítulos anteriores' },
  { texto: TITULO_CARTA_NO_DOSSIE },
  { texto: '# Final do capítulo anterior', prefixo: true },
  { texto: '# Final do último capítulo aceito', prefixo: true },
  { texto: '# Próximo capítulo planejado' },
]

const INDICE_CANON = REGRAS_CABECALHO_DOSSIE.findIndex((r) => r.texto === '# CANON')
const DEPOIS_DO_CANON = REGRAS_CABECALHO_DOSSIE.slice(INDICE_CANON + 1).map((r) => r.texto)

/**
 * Títulos das seções da VOZ que só servem à revisão, como o cabeçalho do dossiê os declara
 * (`Seções da voz só para revisão: [...]`, vindo do `titulosDeVozSoParaRevisao` do `livro.json`).
 * Dossiê sem a linha não declara nenhuma: a voz vai ao escritor inteira.
 */
export function titulosDeVozSoParaRevisaoDoDossie(dossie: string): string[] {
  const bruto = /^Seções da voz só para revisão: (.+)$/mu.exec(dossie)?.[1]
  if (!bruto) return []
  try {
    const lidos: unknown = JSON.parse(bruto)
    return Array.isArray(lidos) ? lidos.filter((t): t is string => typeof t === 'string') : []
  } catch {
    return []
  }
}

/**
 * Tira da VOZ, para o escritor, as seções de revisão que o próprio livro declarou em
 * `titulosDeVozSoParaRevisao` (títulos na língua do projeto, comparados sem maiúsculas):
 * cada uma sai do seu título até o próximo título do mesmo nível ou acima.
 * Sem declaração, nada sai — o motor não conhece título de projeto nenhum.
 */
export function limparVozParaEscrita(blocoVoz: string, titulosSoParaRevisao: readonly string[] = []): string {
  const declarados = new Set(titulosSoParaRevisao.map((t) => t.trim().toLowerCase()))
  if (!declarados.size) return blocoVoz.trimEnd()
  const linhas = blocoVoz.split('\n')
  const nivel = (linha: string) => /^(#{1,6})\s/.exec(linha)?.[1]?.length
  const mantidas: string[] = []
  let pulandoNivel: number | undefined
  for (const linha of linhas) {
    const n = nivel(linha)
    if (pulandoNivel !== undefined) {
      if (n !== undefined && n <= pulandoNivel) pulandoNivel = undefined
      else continue
    }
    if (n !== undefined && declarados.has(linha.slice(n + 1).trim().toLowerCase())) {
      pulandoNivel = n
      continue
    }
    mantidas.push(linha)
  }
  return mantidas.join('\n').replace(/\n{3,}/gu, '\n\n').trimEnd()
}

function planoDoCapituloDoDossie(dossie: string): string {
  const secoes = dividirSecoesDoDossie(dossie)
  return secoes
    .filter((s) => (s.titulo.startsWith('# Plano: ') || s.titulo.startsWith('# Batidas do capítulo: ')) && !planoGeralLongoOmitido(secoes, s))
    .map((s) => s.bloco)
    .join('\n\n')
}

const LIMITE_PLANO_GERAL_CHARS = 15_000

export type SecaoDoDossie = {
  titulo: string
  bloco: string
}

function ehCabecalhoTopo(linha: string): boolean {
  return REGRAS_CABECALHO_DOSSIE.some((r) => (r.prefixo ? linha.startsWith(r.texto) : linha === r.texto))
}

/** Divide o texto produzido por `montarDossie` nas suas seções de topo, sem quebrar dentro de arquivos incluídos. */
export function dividirSecoesDoDossie(dossie: string): SecaoDoDossie[] {
  const linhas = dossie.split('\n')
  const secoes: SecaoDoDossie[] = []
  let tituloAtual = ''
  let linhasAtuais: string[] = []
  const empurrar = () => {
    const bloco = linhasAtuais.join('\n').trimEnd()
    if (bloco) secoes.push({ titulo: tituloAtual, bloco })
  }
  for (let i = 0; i < linhas.length; i++) {
    const linha = linhas[i]!
    const emFronteira = i === 0 || linhas[i - 1] === ''
    if (emFronteira && ehCabecalhoTopo(linha)) {
      if (linhasAtuais.length) empurrar()
      tituloAtual = linha
      linhasAtuais = [linha]
    } else {
      linhasAtuais.push(linha)
    }
  }
  if (linhasAtuais.length) empurrar()
  return secoes
}

function planoGeralLongoOmitido(secoes: readonly SecaoDoDossie[], secao: SecaoDoDossie): boolean {
  if (!secao.titulo.startsWith('# Plano: ')) return false
  if (tituloDePlanoComRecorte(secao.titulo) || secao.bloco.length <= LIMITE_PLANO_GERAL_CHARS) return false
  return secoes.some((s) => s.titulo.startsWith('# Plano: ') && (tituloDePlanoComRecorte(s.titulo) || s.bloco.length <= LIMITE_PLANO_GERAL_CHARS))
}

function filtrarContinuidadeParaRevisor(bloco: string, achados: readonly Achado[]): string {
  const ids = new Set<string>()
  for (const a of achados) {
    const texto = `${a.issue}\n${a.instruction}\n${a.reason ?? ''}\n${a.evidence.kind === 'candidate' ? a.evidence.quote : ''}`
    for (const m of texto.matchAll(/\b[FTA]-[A-Za-z0-9][A-Za-z0-9-]*\b/gu)) ids.add(m[0])
  }
  const quebra = bloco.indexOf('\n\n')
  if (quebra < 0) return ''
  const corpo = bloco.slice(quebra + 2)
  if (!corpo.includes('## Resumos')) {
    if (!ids.size) return ''
    const filtradas = corpo.split('\n').filter((l) => [...ids].some((id) => l.includes(id)))
    return filtradas.length ? `${bloco.slice(0, quebra)}\n\n${filtradas.join('\n')}` : ''
  }
  const subblocos = corpo.split(/(?=^## )/mu).map((b) => b.trim()).filter(Boolean)
  const mantidos: string[] = []
  for (const sub of subblocos) {
    if (sub.startsWith('## Resumos')) {
      mantidos.push(sub)
    } else if (ids.size) {
      const linhas = sub.split('\n')
      const cab = linhas[0]!
      const batem = linhas.slice(1).filter((l) => [...ids].some((id) => l.includes(id)))
      if (batem.length) mantidos.push([cab, ...batem].join('\n'))
    }
  }
  return mantidos.length ? `${bloco.slice(0, quebra)}\n\n${mantidos.join('\n\n')}` : ''
}

/** A carta ao escritor (`# Carta do livro até aqui`) é só do escritor: quem audita ou revisa o capítulo não a recebe. */
export function dossieSemCartaDoLivro(dossie: string): string {
  const secoes = dividirSecoesDoDossie(dossie)
  if (!secoes.some((s) => s.titulo === TITULO_CARTA_NO_DOSSIE)) return dossie
  return secoes.filter((s) => s.titulo !== TITULO_CARTA_NO_DOSSIE).map((s) => s.bloco).join('\n\n')
}

/**
 * Dossiê enxuto para o revisor: preserva 100% de VOZ, CANON, plano específico do capítulo, regras, Memória, finais
 * aceitos, resumos de todos os capítulos e fatos/fios citados nos `achados`, removendo seções que não guiam correção pontual.
 */
export function dossieParaRevisor(dossie: string, achados: readonly Achado[] = []): string {
  const secoes = dividirSecoesDoDossie(dossie)
  const out: string[] = []
  for (const s of secoes) {
    if (
      s.titulo.startsWith('# Planejamento do livro: ') ||
      s.titulo.startsWith('# Lembretes (operacionais') ||
      s.titulo.startsWith('# Ecos de capítulos anteriores') ||
      s.titulo === TITULO_CARTA_NO_DOSSIE ||
      s.titulo.startsWith('# Próximo capítulo planejado')
    ) {
      continue
    }
    if (planoGeralLongoOmitido(secoes, s)) continue
    if (s.titulo === '# CONTINUIDADE aceita até o capítulo anterior') {
      const filtrada = filtrarContinuidadeParaRevisor(s.bloco, achados)
      if (filtrada) out.push(filtrada)
      continue
    }
    out.push(s.bloco)
  }
  return out.join('\n\n')
}

/** O título da seção de plano traz recorte declarado (`(seção)` ou `(linhas a–b)`, com papel depois)? */
function tituloDePlanoComRecorte(titulo: string): boolean {
  return /\)(?:\s*\[papel:[^\]]+\])?\s*$/u.test(titulo)
}

/**
 * Dossiê enxuto para o escritor: preserva CANON, plano específico (substituído por batidas quando existirem),
 * regras (sem as seções declaradas com papel `ledger`), continuidade compacta, memória, lembretes, ecos e finais aceitos; move `# VOZ` e
 * `# Exemplos de referência da voz` para o fim do dossiê, logo antes do pedido; omite planos gerais > 15 KB
 * (ex.: CONCEPCAO.md) quando há plano específico do capítulo.
 */
export function dossieParaEscritor(dossie: string): string {
  const secoes = dividirSecoesDoDossie(dossie)
  const temBatidas = secoes.some((x) => x.titulo.startsWith('# Batidas do capítulo: '))
  const out: string[] = []
  let secaoVoz: string | undefined
  let secaoExemplosVoz: string | undefined
  for (const s of secoes) {
    if (s.titulo === '# Referências de revisão' || s.titulo.startsWith('# Próximo capítulo planejado')) continue
    if (s.titulo.startsWith('# Plano: ') && papelDeclaradoNoTitulo(s.titulo) === 'ledger') continue
    if (
      s.titulo.startsWith('# Planejamento do livro: ') &&
      s.bloco.length > LIMITE_PLANO_GERAL_CHARS &&
      (temBatidas || secoes.some((x) => x.titulo.startsWith('# Plano: ') && tituloDePlanoComRecorte(x.titulo)))
    ) {
      continue
    }
    if (planoGeralLongoOmitido(secoes, s)) continue
    if (s.titulo === '# VOZ') {
      secaoVoz = limparVozParaEscrita(s.bloco, titulosDeVozSoParaRevisaoDoDossie(dossie))
      continue
    }
    if (s.titulo === '# Exemplos de referência da voz') {
      secaoExemplosVoz = s.bloco
      continue
    }
    out.push(s.bloco)
  }
  if (secaoVoz) out.push(secaoVoz)
  if (secaoExemplosVoz) out.push(secaoExemplosVoz)
  return out.join('\n\n')
}

/**
 * Dossiê estável do Auditor Factual (idêntico na auditoria e na reauditoria): mantém capítulo, CANON, plano específico
 * do capítulo, CONTINUIDADE compacta, Memória e final do capítulo anterior; omite VOZ, exemplos, revisão de voz,
 * Lembretes, Ecos, Próximo capítulo, final do mesmo narrador e concepção geral > 15 KB.
 */
export function dossieParaAuditorFactual(dossie: string): string {
  const secoes = dividirSecoesDoDossie(dossie)
  const out: string[] = []
  for (const s of secoes) {
    if (
      s.titulo === '# VOZ' ||
      s.titulo === '# Exemplos de referência da voz' ||
      s.titulo === '# Referências de revisão' ||
      s.titulo.startsWith('# Planejamento do livro: ') ||
      s.titulo.startsWith('# Lembretes (operacionais') ||
      s.titulo.startsWith('# Ecos de capítulos anteriores') ||
      s.titulo === TITULO_CARTA_NO_DOSSIE ||
      s.titulo.startsWith('# Final do último capítulo aceito') ||
      s.titulo.startsWith('# Próximo capítulo planejado')
    ) {
      continue
    }
    if (planoGeralLongoOmitido(secoes, s)) continue
    out.push(s.bloco)
  }
  return out.join('\n\n')
}

function escaparRegex(texto: string): string {
  return texto.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')
}

/**
 * Ficha do narrador tirada do CANON pelo nome dele (que o cabeçalho do dossiê declara a partir do
 * `pov` do capítulo): vale lista, tabela ou título com o nome, em qualquer seção do CANON — nenhum
 * título de seção do projeto é exigido. Sem nome achado, nenhuma ficha vai: o auditor de voz julga a
 * voz, e o CANON inteiro o puxaria para achado factual, que é do auditor factual.
 */
function fichaDoNarradorNoCanon(secoes: readonly SecaoDoDossie[]): string | undefined {
  const secCanon = secoes.find((s) => s.titulo === '# CANON')
  if (!secCanon) {
    console.warn('[auditor-voz] Seção # CANON ausente no dossiê; ficha do narrador não incluída.')
    return undefined
  }
  const corpo = secCanon.bloco.replace(/^# CANON[^\n]*\n?/u, '').trim()
  const secCap = secoes.find((s) => s.titulo === '# Capítulo')
  const narrador = secCap ? /^Narrador:\s*(.+)$/mu.exec(secCap.bloco)?.[1]?.trim() : undefined
  if (!narrador) {
    console.warn('[auditor-voz] Campo Narrador ausente em # Capítulo; ficha do narrador não incluída.')
    return undefined
  }
  const linhas = corpo.split('\n')
  const esc = escaparRegex(narrador)
  const nivel = (linha: string) => /^(#{1,6})\s/.exec(linha)?.[1]?.length
  const idxItem = linhas.findIndex((l) => new RegExp(`^-\\s+\\*\\*${esc}(?:\\*\\*|\\s|$)`, 'iu').test(l) || new RegExp(`^-\\s+${esc}(?:\\s|—|:|$)`, 'iu').test(l))
  if (idxItem >= 0) {
    const bloco = [linhas[idxItem]!]
    for (let i = idxItem + 1; i < linhas.length; i++) {
      const l = linhas[i]!
      if (l !== '' && !/^[ \t]/u.test(l)) break
      bloco.push(l)
    }
    return `# Ficha do narrador (CANON)\n\n${bloco.join('\n').trimEnd()}`
  }
  const linhaTabela = linhas.find((l) => new RegExp(`^\\|\\s*\\*\\*${esc}(?:\\*\\*|\\s|\\|)`, 'iu').test(l))
  if (linhaTabela) return `# Ficha do narrador (CANON)\n\n${linhaTabela.trimEnd()}`
  const idxTitulo = linhas.findIndex((l) => {
    const n = nivel(l)
    return n !== undefined && new RegExp(`^#{1,6}\\s+\\*\\*${esc}(?:\\*\\*|\\s)`, 'iu').test(l)
  })
  if (idxTitulo >= 0) {
    const nivelTitulo = nivel(linhas[idxTitulo]!)!
    const bloco = [linhas[idxTitulo]!]
    for (let i = idxTitulo + 1; i < linhas.length; i++) {
      const n = nivel(linhas[i]!)
      if (n !== undefined && n <= nivelTitulo) break
      bloco.push(linhas[i]!)
    }
    return `# Ficha do narrador (CANON)\n\n${bloco.join('\n').trimEnd()}`
  }
  console.warn(`[auditor-voz] Ficha de "${narrador}" não encontrada no CANON; ficha do narrador não incluída.`)
  return undefined
}

/**
 * Dossiê estável e mínimo do Auditor de Voz / Afinador (idêntico entre rodadas para bater cache do Claude): mantém
 * `# Capítulo`, `# VOZ` completo (inclusive listas de vigilância), `# Exemplos de referência da voz`,
 * `# Referências de revisão`, a ficha do narrador tirada do `# CANON`, as seções de plano com papel `rules` e
 * `# Final do último capítulo aceito`.
 */
export function dossieParaAuditorVoz(dossie: string): string {
  const secoes = dividirSecoesDoDossie(dossie)
  const out: string[] = []
  let incluiuCanon = false
  for (const s of secoes) {
    const ehRegraDeLivro = s.titulo.startsWith('# Plano: ') && papelDeclaradoNoTitulo(s.titulo) === 'rules'
    if (
      s.titulo === '# Capítulo' ||
      s.titulo === '# VOZ' ||
      s.titulo === '# Exemplos de referência da voz' ||
      s.titulo === '# Referências de revisão' ||
      ehRegraDeLivro ||
      s.titulo.startsWith('# Final do último capítulo aceito')
    ) {
      out.push(s.bloco)
      continue
    }
    if (s.titulo === '# CANON') {
      incluiuCanon = true
      const ficha = fichaDoNarradorNoCanon(secoes)
      if (ficha) out.push(ficha)
    }
  }
  if (!incluiuCanon) {
    console.warn('[auditor-voz] Seção # CANON ausente no dossiê; ficha do narrador não incluída.')
  }
  return out.join('\n\n')
}

/**
 * Dossiê para reauditoria: mantém VOZ, CANON, plano específico do capítulo, regras, CONTINUIDADE aceita inteira, Memória
 * inteira e finais aceitos; omite apenas Lembretes, Ecos, Próximo capítulo e Concepção geral > 15 KB quando há plano específico.
 */
export function dossieParaReauditoria(dossie: string): string {
  const secoes = dividirSecoesDoDossie(dossie)
  const out: string[] = []
  for (const s of secoes) {
    if (
      s.titulo.startsWith('# Planejamento do livro: ') ||
      s.titulo.startsWith('# Lembretes (operacionais') ||
      s.titulo.startsWith('# Ecos de capítulos anteriores') ||
      s.titulo === TITULO_CARTA_NO_DOSSIE ||
      s.titulo.startsWith('# Próximo capítulo planejado')
    ) {
      continue
    }
    if (planoGeralLongoOmitido(secoes, s)) continue
    out.push(s.bloco)
  }
  return out.join('\n\n')
}

/** O CANON do dossiê, sem as seções do motor que vêm depois dele. */
export function canonDoDossie(dossie: string): string {
  const marca = '\n\n# CANON\n\n'
  const inicio = dossie.indexOf(marca)
  if (inicio < 0) return ''
  const corpo = inicio + marca.length
  const fins = DEPOIS_DO_CANON.map((t) => dossie.indexOf(`\n\n${t}`, corpo)).filter((i) => i >= 0)
  return dossie.slice(corpo, fins.length ? Math.min(...fins) : undefined).trim()
}

/** Cabeçalho do dossiê (ID, título, narrador, idioma): o registrador precisa do ID para os IDs novos. */
function cabecalhoDoDossie(dossie: string): string {
  const fim = dossie.indexOf('\n\n# VOZ\n\n')
  return (fim < 0 ? '' : dossie.slice(0, fim)).replace(/^# Capítulo\n\n/, '').trim()
}

function formatarContinuidadeAceitaRegistrador(continuidadeAceita: unknown): string {
  if (
    continuidadeAceita !== null &&
    typeof continuidadeAceita === 'object' &&
    Array.isArray((continuidadeAceita as Partial<ProjecaoDeContinuidade>).summaries) &&
    Array.isArray((continuidadeAceita as Partial<ProjecaoDeContinuidade>).facts) &&
    Array.isArray((continuidadeAceita as Partial<ProjecaoDeContinuidade>).openThreads)
  ) {
    return formatarContinuidadeCompacta(continuidadeAceita as ProjecaoDeContinuidade)
  }
  return JSON.stringify(continuidadeAceita)
}

/**
 * Pedido do registrador da memória (tarefa de 07/12/2026): CANON, VOZ (só para os nomes), a continuidade aceita até o
 * capítulo anterior e o texto final. Não leva o dossiê inteiro. `continuidadeAnterior` é a continuidade já aceita deste
 * mesmo capítulo, quando ele é regravado (aplicação de revisão de ato).
 */
export function pedidoRegistrador(args: {
  dossie: string
  texto: string
  continuidadeAceita: unknown
  continuidadeAnterior?: Parecer['continuity']
}): string {
  const anterior = args.continuidadeAnterior
    ? `\n\n# Continuidade registrada antes para este capítulo\n\nO texto mudou desde então. Repita com o mesmo ID cada item cuja citação continua no texto final.\n\n${JSON.stringify(args.continuidadeAnterior)}`
    : ''
  return (
    `# Capítulo\n\n${cabecalhoDoDossie(args.dossie)}\n\n# CANON\n\n${canonDoDossie(args.dossie)}\n\n# VOZ (só para a grafia dos nomes)\n\n${vozDoDossie(args.dossie).trim()}` +
    `\n\n# Continuidade aceita até o capítulo anterior\n\n${formatarContinuidadeAceitaRegistrador(args.continuidadeAceita)}${anterior}` +
    `\n\n# Texto final do capítulo\n\n${args.texto}\n\n# Pedido\n\nRegistre o delta de continuidade do texto final inteiro e responda só com o JSON.`
  )
}
