import { createCliModel } from './cli-model'

/** Modelo do agy, o mesmo de `agy models` (conferido em 03/12/2026). Papel dele hoje: segundo leitor de ato (10/12/2026). */
export const AGY_MODELO = 'gemini-4-neon-high'

/**
 * Ajustes da sessão do agy como agente de verdade: roda com `cwd` na raiz do livro, LÊ os arquivos dele e não faz mais nada.
 * Só por `--settings`, sem tocar em ~/.gemini.
 *
 * Fontes (documentação consultada da CLI do agy):
 * - `--settings`: "Settings for this session only, never saved: a JSON object of settings.json keys, inline or as a file
 *   path" (`agy --help`, v1.5.20).
 * - Antes o motor usava `toolPermission: "strict"`, que "prompts before every tool action, including file reads, even if an
 *   allow rule matches" (d_cli_reference.txt:163); em headless, "Any tool action that requires approval it can't obtain
 *   in headless mode is soft-denied" (d_cli_headless.txt:270). Strict negaria até a leitura. Por isso sai o `strict` e fica
 *   o padrão `request-review` ("prompts for write, bash, web, and MCP tools unless an allow rule covers them": leitura
 *   não está na lista), com as negações abaixo, que "apply in every mode" (d_cli_reference.txt:163).
 * - `permissions.deny`, `Deny > Ask > Allow` (d_permissions.txt:270). Cada ação com o curinga `*`: "passing the global
 *   wildcard * ... matches all targets within that entire action namespace" (d_permissions.txt:293). Negados: `write_file`
 *   (escrita de arquivo), `command` (comando; "Covers the command whether it runs inside or outside the terminal
 *   sandbox", d_permissions.txt:288), `read_url` e `execute_url` (web e navegador) e `mcp`. `unsandboxed` fica de fora:
 *   "Business and enterprise accounts only. Other accounts ignore unsandboxed rules and show a warning".
 *   Negar escrita não nega leitura: só "Deny read implies deny write" vale (d_permissions.txt:298), e não o contrário.
 * - `permissions.allow` com `read_file(<raiz do livro>)`: "Matches absolute paths ... Grants recursive read access to all
 *   contained files and folders" (d_permissions.txt:284).
 * - `allowNonWorkspaceAccess: false` ("Lets the agent read and edit files outside your workspace folders", padrão false,
 *   d_cli_reference.txt:171) e `enableTerminalSandbox: true` (d_cli_reference.txt:172), ambos já eram o padrão ou reforço.
 * - Leitura fora do livro: não há como negá-la com uma regra só (Deny vence Allow, e `read_file(*)` negado negaria o livro
 *   também). Ela fica por conta do padrão: "non-workspace file access ... default to Ask" (d_permissions.txt:318), que em
 *   headless é negado; e a raiz do livro é a pasta de trabalho e entra no workspace por `--add-dir` (agy --help). A doc não
 *   diz com todas as letras que o `cwd` é a raiz do workspace; isso não foi provado com o agy real.
 */
export function ajustesDoAgy(raizDoLivro: string) {
  return {
    toolPermission: 'request-review',
    allowNonWorkspaceAccess: false,
    enableTerminalSandbox: true,
    permissions: {
      allow: [`read_file(${raizDoLivro})`],
      deny: ['write_file(*)', 'command(*)', 'read_url(*)', 'execute_url(*)', 'mcp(*)'],
    },
  }
}

export function argumentosDoAgy(raizDoLivro: string): string[] {
  return [
    '--input-format',
    'stream-json',
    '--output-format',
    'stream-json',
    '--model',
    AGY_MODELO,
    // "Run in a terminal sandbox with OS containment restrictions enabled" (docs/cli/reference).
    '--sandbox',
    // "Add a directory to the workspace" (`agy --help`): a raiz do livro é o workspace da sessão.
    '--add-dir',
    raizDoLivro,
    '--settings',
    JSON.stringify(ajustesDoAgy(raizDoLivro)),
  ]
}

export function criarModeloDoAgy(opcoes: { exigirCwd: boolean; semMarcaDeConta?: boolean }) {
  return createCliModel({
    cli: 'agy',
    command: 'agy',
    args: (cwd) => {
      if (!cwd) throw new Error('O agy precisa da pasta do livro como pasta de trabalho')
      return argumentosDoAgy(cwd)
    },
    exigirCwd: opcoes.exigirCwd,
    ...(opcoes.semMarcaDeConta ? { semMarcaDeConta: true } : {}),
    modelId: `agy/${AGY_MODELO}`,
    encodeInput: (prompt) => `${JSON.stringify({ event: 'user', message: { content: prompt } })}\n`,
  })
}

/**
 * O do segundo leitor de ato (sempre com a pasta do livro, `providerOptions.plot.cwd`). Sem marca de conta: 401/403 do agy não
 * grava `plot_indisponibilidade` e uma marca antiga não o impede, porque cada ato tenta o agy de novo e o ato segue sem ele.
 */
export const agySegundoLeitorModel = criarModeloDoAgy({ exigirCwd: true, semMarcaDeConta: true })
