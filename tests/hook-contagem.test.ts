import { spawnSync } from 'node:child_process'
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { hooksDoEscritorAgente } from '../src/livro/hook-contagem'
import { settingsEscritorAgente } from '../src/livro/livro'
import { pedidoEscritorAgente, pedidoReescritaAgente } from '../src/livro/pedidos'
import { contarPalavras } from '../src/livro/revisao'
import { criarLivro, LIVRO } from './helpers/livro'
import { pastaTemp } from './helpers/tmp'

function rodarHook(comando: string, stdin: unknown) {
  return spawnSync('sh', ['-c', comando], { input: typeof stdin === 'string' ? stdin : JSON.stringify(stdin), encoding: 'utf8' })
}

describe('hook de contagem do escritor-agente', () => {
  afterEach(() => {
    delete process.env.PLOT_LIVROS_DIR
    delete process.env.PLOT_DADOS_DIR
  })

  it('o settings do agente leva o hook PostToolUse com matcher, mínimo e máximo do capítulo; sem a pasta da run, não leva', async () => {
    const raiz = await pastaTemp('hook-settings')
    process.env.PLOT_LIVROS_DIR = raiz
    process.env.PLOT_DADOS_DIR = join(raiz, 'dados')
    await criarLivro(raiz)
    expect(JSON.parse(await settingsEscritorAgente(LIVRO, 'P01')).hooks).toBeUndefined()
    const settings = JSON.parse(await settingsEscritorAgente(LIVRO, 'P01', '/tmp/run-x')) as {
      hooks: { PostToolUse: { matcher: string; hooks: { type: string; command: string }[] }[] }
      permissions: { allow: string[] }
    }
    const [bloco] = settings.hooks.PostToolUse
    expect(bloco!.matcher).toBe('Write|Edit')
    expect(bloco!.hooks[0]!.type).toBe('command')
    expect(bloco!.hooks[0]!.command).toMatch(/ \d+ \d+ '\/tmp\/run-x\/rascunho\.md'$/)
    expect(settings.permissions.allow).not.toContain('Bash')
  })

  it('o comando devolve o JSON do hook com a mesma contagem de contarPalavras, e só para o rascunho da run', async () => {
    const pasta = await pastaTemp('hook-run')
    const rascunho = join(pasta, 'rascunho.md')
    const textos = ['', '   \n ', 'um', '  um dois\ttrês\n\nquatro  ', 'Ação — “aspas”, ponto.\n\n- item um\n- item dois nbsp ']
    const comando = hooksDoEscritorAgente({ min: 2800, max: 3200 }, rascunho).PostToolUse[0]!.hooks[0]!.command
    for (const texto of textos) {
      await writeFile(rascunho, texto, 'utf8')
      for (const ferramenta of ['Write', 'Edit']) {
        const r = rodarHook(comando, { tool_name: ferramenta, tool_input: { file_path: rascunho } })
        expect(r.status).toBe(0)
        expect(JSON.parse(r.stdout)).toEqual({
          hookSpecificOutput: { hookEventName: 'PostToolUse', additionalContext: `rascunho.md: ${contarPalavras(texto)} palavras (mínimo 2800, máximo 3200)` },
        })
      }
    }
    // Outro arquivo, entrada inválida ou vazia: exit 0 sem saída.
    await mkdir(join(pasta, 'sub'), { recursive: true })
    await writeFile(join(pasta, 'sub', 'rascunho.md'), 'a b c', 'utf8')
    for (const entrada of [{ tool_input: { file_path: join(pasta, 'sub', 'rascunho.md') } }, { tool_input: { file_path: join(pasta, 'dossie.md') } }, 'não é json', '']) {
      const r = rodarHook(comando, entrada)
      expect(r.status).toBe(0)
      expect(r.stdout).toBe('')
    }
  })

  it('o comando aguenta aspas simples no caminho da pasta', async () => {
    const pasta = await pastaTemp("hook-o'run")
    const rascunho = join(pasta, 'rascunho.md')
    await writeFile(rascunho, 'a b c d', 'utf8')
    const comando = hooksDoEscritorAgente({ min: 10, max: 20 }, rascunho).PostToolUse[0]!.hooks[0]!.command
    const r = rodarHook(comando, { tool_input: { file_path: rascunho } })
    expect(JSON.parse(r.stdout).hookSpecificOutput.additionalContext).toBe('rascunho.md: 4 palavras (mínimo 10, máximo 20)')
  })

  it('o pedido ao escritor-agente avisa que a contagem aparece a cada gravação', () => {
    expect(pedidoEscritorAgente('/tmp/p', 3700)).toContain('a contagem de palavras do arquivo aparece como lembrete do sistema')
    expect(pedidoReescritaAgente('/tmp/p', 'F1')).toContain('a contagem de palavras do arquivo aparece como lembrete do sistema')
  })
})
