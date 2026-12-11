import { createCliModel } from './cli-model'

// `claude --model <alias>`: "--model <model>" aceita o alias do modelo (`claude --help`, Fase 2).
// `--effort <level>` (`claude --help`, 2.1.337): o esforço vai sempre explícito, para o motor não depender do
// `~/.claude/settings.json` do autor (ordem de resolução em https://code.claude.com/docs/en/model-config, "Adjust effort
// level"; a flag vem antes das configurações do usuário). Critério, da mesma página ("Choose an effort level", consultada em
// 06/12/2026): `medium` é o padrão calibrado do Opus 5.5 e era o nível em que escritor, revisor e intimidade já rodavam;
// `high` é para "work where verification matters", o caso do auditor (verificar é o papel, e ele é a última palavra). O
// revisor fica em `medium`: só corrige a lista que recebe, e o código e a reauditoria conferem o que ele faz. Decisão do
// autor em 06/12/2026.
//
// Sonnet (registrador da memória, 07/12/2026): `claude --help` 2.1.337 lista `sonnet` entre os aliases de `--model`
// ("Use an alias for the latest model (e.g. 'fable', 'opus', or 'sonnet')"). A tabela de esforço de
// https://code.claude.com/docs/en/model-config (consultada em 07/12/2026) dá a Sonnet 5.5 os níveis low a max; `medium`
// segue a regra de cima: explícito, e sem `high` porque o registrador não julga, só registra.
// Desligar fontes de configuração (`--setting-sources ''`) e rodar fora de git (`cli-model.ts`) tira do prompt:
// - diretriz `# Language` ("Always respond in pt-br... Technical terms and code identifiers...") e `additionalDirectories`
//   do `~/.claude/settings.json`;
// - aviso de git worktree, `git stash` e `Is a git repository: true` do `# Environment`.
// `--bare` não serve porque recusa OAuth/keychain e exige `ANTHROPIC_API_KEY` ou `apiKeyHelper` (o autor roda por
// assinatura). O prefixo "You are a Claude agent, built on Anthropic's Claude Agent SDK.", o bloco base `# Environment`,
// o lembrete de modelo/data e `# userEmail` são fixos da CLI e não saem por flag.
function claude(modelo: 'opus' | 'sonnet', esforco: 'medium' | 'high') {
  return createCliModel({
    cli: 'claude',
    command: 'claude',
    args: [
      '-p',
      '--model',
      modelo,
      '--effort',
      esforco,
      '--output-format',
      'json',
      '--tools',
      '',
      '--no-session-persistence',
      '--safe-mode',
      '--setting-sources',
      '',
    ],
    modelId: `claude/${modelo}-${esforco}`,
    systemPromptFlag: '--system-prompt',
  })
}

/** Escritor, revisor e intimidade. */
export const claudeOpusMedioModel = claude('opus', 'medium')
/** Auditor. */
export const claudeOpusAltoModel = claude('opus', 'high')
/** Registrador da memória. */
export const claudeSonnetMedioModel = claude('sonnet', 'medium')
