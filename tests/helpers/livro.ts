import { execFileSync } from 'node:child_process'
import { mkdir, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'

export const LIVRO = 'livro-teste'

const ref = (path: string, section?: string) => (section ? { path, section } : { path })

/** Livro pequeno, com dois capítulos. P01 já tem manuscrito aceito, para o dossiê de P02 trazer o final dele. */
export async function criarLivro(raiz: string, opcoes: { semMarcadores?: boolean; atos?: unknown[] } = {}) {
  const pasta = join(raiz, LIVRO)
  const escrever = async (relativo: string, texto: string) => {
    await mkdir(dirname(join(pasta, relativo)), { recursive: true })
    await writeFile(join(pasta, relativo), texto)
  }
  const capitulo = (n: number, id: string) => ({
    id,
    order: n,
    title: `Titulo ${id}`,
    pov: 'Remi',
    wordRange: { min: 40, max: 400 },
    // Sem marcadores: o `livro.json` nem declara `sceneIds`, como nos livros reais.
    ...(opcoes.semMarcadores ? {} : { sceneIds: [`S${n}A`, `S${n}B`] }),
    plan: [ref('planejamento/CONCEPCAO.md'), ref('planejamento/MAPA.md', `### Capítulo 0${n} (${id})`)],
    voiceRefs: [ref('VOZ.md')],
    outputPath: `manuscrito/${id}.md`,
  })
  await escrever(
    'livro.json',
    JSON.stringify({
      language: 'en-US',
      // O motor não lê `executores`; o teste o deixa aqui para provar isso (se lesse, o modelo viria daqui).
      executores: { escritor: { executor: 'omp', modelo: 'qualquer' } },
      chapters: [capitulo(1, 'P01'), capitulo(2, 'P02')],
      ...(opcoes.atos ? { atos: opcoes.atos } : {}),
    }),
  )
  await escrever('VOZ.md', '# Voice\n\nVOZ-DO-TESTE: frases curtas, primeira pessoa.\n')
  await escrever('CANON.md', '# Canon\n\nCANON-DO-TESTE: o cais fica na doca nove.\n\n## Personagens\n\n| Personagem | Fatos |\n|---|---|\n| **Remi** | Piloto do cais. |\n')
  await escrever('planejamento/CONCEPCAO.md', '# Concepção\n\nCONCEPCAO-DO-TESTE.\n')
  const cenas = (a: string, b: string) => (opcoes.semMarcadores ? '' : ` Cenas ${a} e ${b}.`)
  await escrever(
    'planejamento/MAPA.md',
    '# Mapa\n\n## Ato I\n\n### Capítulo 01 (P01)\n\nPLANO-DE-P01: Remi chega.' + cenas('S1A', 'S1B') + '\n\n### Capítulo 02 (P02)\n\nPLANO-DE-P02: Remi parte.' + cenas('S2A', 'S2B') + '\n\n#### Detalhe de P02\n\nDETALHE-DE-P02.\n\n## Ato II\n\nFORA-DA-SECAO.\n',
  )
  await escrever('manuscrito/P01.md', `${Array.from({ length: 5 }, (_, i) => (i === 1 ? 'Parágrafo 2 do primeiro capítulo: Remi conferiu o guindaste e a lanterna do cais.' : `Parágrafo ${i + 1} do primeiro capítulo, com algumas palavras para contar.`)).join('\n\n')}\n\nFINAL-DE-P01: a porta se fechou.\n`)
  const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=teste', '-c', 'user.email=teste@localhost', ...args], { cwd: pasta, stdio: 'pipe' }).toString()
  git('init', '-q', '-b', 'main')
  git('add', '-A')
  git('commit', '-q', '-m', 'base')
  return { pasta, git }
}

/** Capítulo candidato de teste: três parágrafos de começos únicos, com frases que as edições vão trocar. */
export const TEXTO_P02 = [
  'Remi abriu a janela de carga e contou os volumes duas vezes antes de falar com ninguém no cais, porque a doca nove não perdoava erro de conta.',
  'Lior esperava junto ao portão com a mochila no ombro e olhava o relógio da torre como quem já sabia que ia perder o turno inteiro de espera.',
  'Quando o guindaste parou, o silêncio caiu sobre as caixas empilhadas, e Remi entendeu que a noite ia ser longa para os dois homens do cais.',
].join('\n\n')

/** Capítulo P01 de teste: termina com a frase que o dossiê de P02 precisa trazer. */
export const TEXTO_P01 = [
  'Remi chegou à doca nove antes do amanhecer e achou o portão aberto, o que nunca acontecia sem ordem do capitão do turno.',
  'No escritório do cais, a carta de embarque esperava sobre a mesa, e Lior a leu em pé, sem tirar a mochila do ombro, devagar.',
  'FINAL-DE-P01: a porta se fechou.',
].join('\n\n')
