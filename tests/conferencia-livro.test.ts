// Fase 1 (livro inteiro): conferência prévia do livro e prompts de reauditoria integral + reescrita limpa.
import { execFileSync } from 'node:child_process'
import { mkdir, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { conferirLivro } from '../src/livro/conferencia'
import { pedidoAuditor, pedidoReescritaAgente } from '../src/livro/pedidos'
import { pastaTemp } from './helpers/tmp'

afterEach(() => {
  delete process.env.PLOT_LIVROS_DIR
  delete process.env.PLOT_DADOS_DIR
})

async function criarLivroMulti(
  raiz: string,
  opcoes: {
    id?: string
    prontos?: string[]
    secaoFaltando?: string
    cenaFaltando?: string
    semGit?: boolean
    semCanon?: boolean
    semCapitulos?: boolean
  } = {},
) {
  const id = opcoes.id ?? 'livro-multi'
  const pasta = join(raiz, id)
  const escrever = async (rel: string, texto: string) => {
    await mkdir(dirname(join(pasta, rel)), { recursive: true })
    await writeFile(join(pasta, rel), texto)
  }
  const caps = opcoes.semCapitulos
    ? []
    : [1, 2, 3].map((n) => ({
        id: `P0${n}`,
        order: n,
        title: `Capítulo ${n}`,
        pov: 'Remi',
        wordRange: { min: 40, max: 400 },
        sceneIds: [`S${n}A`, `S${n}B`],
        plan: [
          { path: 'planejamento/CONCEPCAO.md' },
          { path: 'planejamento/MAPA.md', section: `### Capítulo 0${n} (P0${n})` },
        ],
        voiceRefs: [{ path: 'VOZ.md' }],
        outputPath: `manuscrito/P0${n}.md`,
      }))
  await escrever(
    'livro.json',
    JSON.stringify({
      language: 'pt-BR',
      chapters: caps,
      ...(opcoes.semCapitulos ? {} : { atos: [{ id: 'ato1', titulo: 'Ato I', ultimoCapitulo: 'P02' }] }),
    }),
  )
  await escrever('VOZ.md', '# Voz\n\nRegras de voz.\n')
  if (!opcoes.semCanon) await escrever('CANON.md', '# Canon\n\nFatos do mundo.\n')
  await escrever('planejamento/CONCEPCAO.md', '# Concepção\n\nArco geral.\n')
  const blocosMapa = [1, 2, 3]
    .filter((n) => opcoes.secaoFaltando !== `P0${n}`)
    .map((n) => {
      const cenas = opcoes.cenaFaltando === `P0${n}` ? `S${n}A.` : `S${n}A e S${n}B.`
      return `### Capítulo 0${n} (P0${n})\n\nPlano de P0${n}: ${cenas}`
    })
    .join('\n\n')
  await escrever('planejamento/MAPA.md', `# Mapa\n\n${blocosMapa}\n`)

  for (const pronto of opcoes.prontos ?? []) {
    await escrever(`manuscrito/${pronto}.md`, `Texto já aceito de ${pronto}.\n`)
  }
  if (!opcoes.semGit) {
    const git = (...args: string[]) =>
      execFileSync('git', ['-c', 'user.name=teste', '-c', 'user.email=teste@localhost', ...args], { cwd: pasta, stdio: 'pipe' })
    git('init', '-q', '-b', 'main')
    git('add', '-A')
    git('commit', '-q', '-m', 'base')
  }
  return { id, pasta }
}

describe('conferirLivro', () => {
  it('aprova livro válido, separa prontos e pendentes em ordem e avisa pronto sem continuidade', async () => {
    const raiz = await pastaTemp('conf-livro')
    const livros = join(raiz, 'livros')
    process.env.PLOT_LIVROS_DIR = livros
    await criarLivroMulti(livros, { prontos: ['P01'] })

    const res = await conferirLivro('livro-multi')
    expect(res.bloqueios).toEqual([])
    expect(res.capitulosProntos).toEqual(['P01'])
    expect(res.capitulosPendentes).toEqual(['P02', 'P03'])
    expect(res.avisos.some((a) => /P01.*continuidade\.json/.test(a))).toBe(true)
  })

  it('barra erro estrutural em capítulo futuro (seção ou cena ausente no P03) antes de gastar chamada no P01', async () => {
    const raiz = await pastaTemp('conf-livro-futuro')
    const livros = join(raiz, 'livros')
    process.env.PLOT_LIVROS_DIR = livros
    await criarLivroMulti(livros, { id: 'livro-sec', secaoFaltando: 'P03' })
    await criarLivroMulti(livros, { id: 'livro-cena', cenaFaltando: 'P03' })

    const r1 = await conferirLivro('livro-sec')
    expect(r1.bloqueios).toEqual([expect.stringMatching(/Capítulo P03: seção "### Capítulo 03 \(P03\)"/)])

    const r2 = await conferirLivro('livro-cena')
    expect(r2.bloqueios).toEqual([expect.stringMatching(/Capítulo P03: a cena S3B não aparece no plano/)])
  })

  it('barra livro sem git, sem CANON.md ou com livro.json inválido', async () => {
    const raiz = await pastaTemp('conf-livro-erros')
    const livros = join(raiz, 'livros')
    process.env.PLOT_LIVROS_DIR = livros
    await criarLivroMulti(livros, { id: 'sem-git', semGit: true })
    await criarLivroMulti(livros, { id: 'sem-canon', semCanon: true })
    await criarLivroMulti(livros, { id: 'livro-invalido', semCapitulos: true })

    expect((await conferirLivro('sem-git')).bloqueios[0]).toMatch(/não é um repositório git/)
    expect((await conferirLivro('sem-canon')).bloqueios).toContain('Arquivo declarado não existe (cânone): CANON.md')
    expect((await conferirLivro('livro-invalido')).bloqueios[0]).toMatch(/livro\.json.*não é válido/)
  })

  it('não bloqueia quando todos os capítulos já têm manuscrito, devolvendo aviso', async () => {
    const raiz = await pastaTemp('conf-livro-completo')
    const livros = join(raiz, 'livros')
    process.env.PLOT_LIVROS_DIR = livros
    await criarLivroMulti(livros, { prontos: ['P01', 'P02', 'P03'] })

    const res = await conferirLivro('livro-multi')
    expect(res.bloqueios).toEqual([])
    expect(res.capitulosProntos).toEqual(['P01', 'P02', 'P03'])
    expect(res.capitulosPendentes).toEqual([])
    expect(res.avisos.some((a) => /Todos os 3 capítulos/.test(a))).toBe(true)
  })
})

describe('pedidos de reauditoria integral e reescrita limpa', () => {
  it('pedidoAuditor na reauditoria instrui releitura integral do capítulo todo', () => {
    const prompt = pedidoAuditor(
      'DOSSIE',
      'CANDIDATO COMPLETO',
      [
        {
          id: 'F1',
          severity: 'required',
          basis: 'initial',
          evidence: { kind: 'candidate', quote: 'CANDIDATO' },
          issue: 'erro',
          instruction: 'corrija',
        },
      ],
    )
    expect(prompt).toContain('Releia o candidato inteiro do começo ao fim')
    expect(prompt).toContain('não apenas nos trechos alterados')
    expect(prompt).toContain('CANDIDATO COMPLETO')
  })

  // Achado 8 da auditoria contra o Bun (06/12/2026): o escritor não recebe faixa de palavras (decisão do autor).
  it('pedidoReescritaAgente aponta o dossie.md da pasta e traz o diagnóstico, sem faixa de palavras', () => {
    const prompt = pedidoReescritaAgente('/pasta-x', 'F1: erro de continuidade')
    expect(prompt).toContain('/pasta-x/dossie.md')
    expect(prompt).not.toMatch(/\d+ palavras/)
    expect(prompt).toContain('F1: erro de continuidade')
    expect(prompt).toContain('Reescreva o capítulo completo do zero')
  })
})
