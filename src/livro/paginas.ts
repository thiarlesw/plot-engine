// Páginas da memória da história, montadas por código sobre a continuidade acumulada dos capítulos aceitos antes
//
// Adaptações: o novo tem um dossiê só para todos os papéis, então entram as cinco páginas com conteúdo, na ordem da
// escrita do Bun (modelos-memoria.js:3-7), sem o corte de 4 por etapa nem o inventário (que remetia à ferramenta
// `historia_modelos`, que o novo não tem). Os compromissos são os do acumulado, no estado mais recente de cada ID.
import type { CompromissoAcumulado, ContinuidadeAcumulada, FatoAcumulado } from './continuidade'

type Pagina = { id: string; nome: string; estilo: boolean; conteudo: string }

const citar = (q?: string) => (q ? ` — «${String(q).replace(/\s+/g, ' ').trim()}»` : '')
const capDe = (origin?: { chapterId?: string }) => origin?.chapterId || '?'

function paginaFios(acc: ContinuidadeAcumulada, compromissos: CompromissoAcumulado[]): string | null {
  const abertos = acc.openThreads.filter((t) => ['open', 'advanced'].includes(t.status))
  const pendentes = compromissos.filter((c) => ['open', 'moved'].includes(c.status))
  if (!abertos.length && !pendentes.length) return null
  const linhas: string[] = []
  if (abertos.length) {
    linhas.push('**Fios abertos**')
    for (const t of abertos) {
      const avancou = t.lastUpdate && t.lastUpdate.chapterId !== t.origin?.chapterId ? `, último avanço em ${capDe(t.lastUpdate)}` : ''
      linhas.push(`- ${t.id} (aberto em ${capDe(t.origin)}${avancou}): ${t.description}${citar(t.lastUpdate?.quote || t.origin?.quote)}`)
    }
  }
  if (pendentes.length) {
    if (linhas.length) linhas.push('')
    linhas.push('**Compromissos pendentes**')
    for (const c of pendentes) linhas.push(`- ${c.id} (${c.chapterId}, ${c.status}): ${c.quem} — ${c.oque}; quando: ${c.quando}; onde: ${c.onde}${citar(c.quote)}`)
  }
  return linhas.join('\n')
}

const doTipo = (acc: ContinuidadeAcumulada, ...kinds: string[]) => acc.facts.filter((f) => f.status === 'active' && kinds.includes(f.kind ?? ''))
const linhaFato = (f: FatoAcumulado) => `- ${f.id} (${capDe(f.origin)}): ${f.statement}${citar(f.origin?.quote)}`

function paginaAcordos(acc: ContinuidadeAcumulada, compromissos: CompromissoAcumulado[]): string | null {
  const ditos = doTipo(acc, 'promessa', 'fala')
  if (!compromissos.length && !ditos.length) return null
  const linhas: string[] = []
  if (compromissos.length) {
    linhas.push(
      '**Compromissos registrados, com o estado mais recente**',
      ...compromissos.map((c) => `- ${c.id} (${c.chapterId}, ${c.status}): ${c.quem} — ${c.oque}${citar(c.quote)}`),
    )
  }
  if (ditos.length) {
    if (linhas.length) linhas.push('')
    linhas.push('**Promessas e falas registradas como fato**', ...ditos.map(linhaFato))
  }
  return linhas.join('\n')
}

function paginaLinhaDoTempo(acc: ContinuidadeAcumulada, compromissos: CompromissoAcumulado[]): string | null {
  const comData = compromissos.filter((c) => c.quando && c.quando !== 'a definir')
  const marcas = doTipo(acc, 'tempo')
  if (!comData.length && !marcas.length) return null
  const linhas: string[] = []
  if (marcas.length) {
    linhas.push(
      '**Marcações de tempo do texto** (na ordem dos capítulos; não é calendário)',
      ...marcas.map((f) => `- ${capDe(f.origin)} · ${f.statement}${citar(f.origin?.quote)}`),
    )
  }
  if (comData.length) {
    if (linhas.length) linhas.push('')
    // Adaptado: o Bun dizia "a conferência de datas é feita pelas fichas"; o novo não tem fichas de cena.
    linhas.push(
      '**Marcações de tempo dos compromissos** (na ordem dos capítulos)',
      ...comData.map((c) => `- ${c.chapterId} · ${c.quando}: ${c.quem} — ${c.oque} (${c.status})`),
    )
  }
  return linhas.join('\n')
}

function paginaQuemSabe(acc: ContinuidadeAcumulada): string | null {
  const fatos = acc.facts.filter((f) => f.status === 'active' && (f.kind === 'saber' || f.sabem?.length))
  if (!fatos.length) return null
  const linhas = ['**Saberes registrados, com quem ficou sabendo depois** (quem viveu a cena de origem sabe desde ela; confira na cena antes de dar o saber ao narrador)']
  for (const f of fatos) {
    linhas.push(linhaFato(f))
    for (const s of f.sabem ?? []) linhas.push(`  - sabem desde ${s.desde}: ${s.quem.join(', ')}${citar(s.quote)}`)
  }
  return linhas.join('\n')
}

function paginaRepertorio(acc: ContinuidadeAcumulada): string | null {
  const porMotivo = new Map<string, { nome: string; capitulos: string[] }>()
  for (const f of acc.facts) {
    if (f.status !== 'active' || !f.motivo) continue
    const chave = f.motivo.trim().toLowerCase()
    const item = porMotivo.get(chave) ?? { nome: f.motivo.trim(), capitulos: [] }
    item.capitulos.push(capDe(f.origin))
    porMotivo.set(chave, item)
  }
  if (!porMotivo.size) return null
  const itens = [...porMotivo.values()].sort((a, b) => b.capitulos.length - a.capitulos.length)
  return [
    '**Motivos que já voltaram** (gestos, imagens e objetos marcados pelo auditor; mais usados primeiro)',
    ...itens.map((i) => `- ${i.nome} — ${[...new Set(i.capitulos)].join(', ')} (${i.capitulos.length} ${i.capitulos.length === 1 ? 'vez' : 'vezes'})`),
  ].join('\n')
}

/** As páginas com conteúdo, na ordem da escrita do Bun (estilo primeiro, depois enredo). Página vazia não entra. */
export function paginasDaMemoria(acc: ContinuidadeAcumulada): Pagina[] {
  const compromissos = acc.commitments
  const todas: Array<Omit<Pagina, 'conteudo'> & { conteudo: string | null }> = [
    { id: 'repertorio-recorrente', nome: 'Repertório recorrente', estilo: true, conteudo: paginaRepertorio(acc) },
    { id: 'linha-do-tempo', nome: 'Linha do tempo da história', estilo: false, conteudo: paginaLinhaDoTempo(acc, compromissos) },
    { id: 'quem-sabe-o-que', nome: 'Quem sabe o quê', estilo: false, conteudo: paginaQuemSabe(acc) },
    { id: 'fios-e-promessas', nome: 'Fios e promessas em aberto', estilo: false, conteudo: paginaFios(acc, compromissos) },
    { id: 'acordos-e-licoes', nome: 'Acordos e lições já ditos', estilo: false, conteudo: paginaAcordos(acc, compromissos) },
  ]
  return todas.filter((p): p is Pagina => Boolean(p.conteudo))
}

/** Seção do dossiê com as páginas (texto de cabeçalho e de uso do Bun, estado.js:2876-2911). Vazia sem página. */
export function secaoPaginas(acc: ContinuidadeAcumulada): string {
  const paginas = paginasDaMemoria(acc)
  if (!paginas.length) return ''
  const out = [
    '# Memória da história preparada para este capítulo',
    'Material de apoio, não autoridade: a VOZ do projeto, o cânone, o planejamento e as diretivas autorais prevalecem sobre os modelos. O conteúdo integral abaixo é orientação de conjunto ou mapa de pesquisa, não substitui as fontes aprovadas.',
  ]
  for (const p of paginas) {
    out.push('', `## ${p.nome} (${p.id})`)
    out.push(
      p.estilo
        ? 'Orientação de estilo do conjunto; a VOZ e as diretivas autorais prevalecem. Pode conter referências a capítulos posteriores e não prova conhecimento do POV.'
        : 'Mapa de pesquisa de continuidade; não prova conhecimento do POV. Confirme em quem-sabe-o-que ou na cena de origem que o narrador já sabia cada fato antes de usá-lo.',
    )
    out.push('', p.conteudo)
  }
  out.push(
    '',
    '## Conhecimento permitido ao POV',
    'Um fato antecedente com order menor que o capítulo não prova que o narrador o sabe. Antes de atribuí-lo ao POV, confira quem-sabe-o-que ou a cena de origem e o momento em que foi revelado.',
  )
  return out.join('\n')
}
