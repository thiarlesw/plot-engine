# Arquitetura

Curta e verdadeira: como as peças se ligam, onde o estado mora e o que
acontece quando algo cai no meio.

## As três funções no Inngest

O motor registra exatamente três funções no servidor Inngest local
(`src/inngest/funcoes.ts`):

| Função | Id | Papel |
|---|---|---|
| `capitulo` | `capitulo` | Um capítulo do início ao aceite (ou à espera do autor) |
| `revisao-de-ato` | `revisao-de-ato` | Leitura de um ato ou do livro inteiro, com aplicação opcional dos erros |
| `livro` | `livro` | Orquestrador da esteira do livro: capítulos, revisões de ato, portão final e fechamento |

Nada chega ao Inngest por rota HTTP de entrada: a app Hono registra a
reserva da run no banco local, envia um evento (`plot/capitulo.executar`,
`plot/livro.avancar` etc.) e a função correspondente roda. A conexão é
feita pelo `connect` do Inngest: a app abre um WebSocket de saída para o
gateway (`ws://127.0.0.1:8289/v0/connect`, aberto pelo `inngest start`) e
se registra sozinha. `conexaoInngest: "ACTIVE"` em `GET /plot/saude` é o
sinal de que esse caminho está de pé.

## Passos, checkpoints e a fonte de verdade

Cada etapa é um `step.run` com nome estável (`conferir-plano`, `escrever`,
`auditar-factual`, `promover`...). O estado oficial da run **não** é o
painel do Inngest: é o banco SQLite do motor (`$PLOT_DADOS_DIR/plot-motor.db`,
tabelas `plot_runs`, `plot_decisoes`, `plot_recibos`, `plot_dossies`,
`plot_indisponibilidade`, `plot_memoria*`). As rotas GET leem dele. Isso
permite que o modo supervisionado encerre a run do Inngest ao chegar em
`esperando_autor` e só dispare uma continuação com o mesmo `sessaoId`
quando o autor decide (`POST /plot/decidir`) — sem espera longa, sem
Redis, sem processo segurando a run aberta.

Antes de cada continuação o motor grava um checkpoint no payload da run
(texto, pareceres, rodada), então retomar `falhou`, `cancelado` ou
`expirada` não repete o que já foi pago.

## Recibos: nenhuma chamada válida é paga duas vezes

Toda chamada a CLI passa por `pagarUmaVez` (`src/recibo.ts`) e grava um
recibo com o prompt exato, a resposta bruta e o consumo informado pela
CLI. Em retomada, a mesma chave (run + passo + efeito + prompt) devolve a
resposta guardada — se ela foi validada como boa. Resposta inválida é
marcada com `valido = 0`, nunca reaproveitada, e autoriza **um** reenvio
com o erro anexado (`<efeito>:reenvio`), que devolve a mesma resposta só
com a forma corrigida quando existe.

Respostas estruturadas são extraídas e validadas com Zod **fora** do
`step.run`, junto com a conferência literária (citações exatas no texto,
prefixos de achado, tetos). O que não valida falha a run na primeira vez —
exceto o desligamento, abaixo.

## Uma CLI por vez

As chamadas a `claude` e `agy` são serializadas globalmente:
`chamadasDeCliEmCurso` garante um processo por vez entre todos os livros
e papéis. O escritor e a intimidade rodam como agentes cercados (a pasta
de trabalho é uma pasta temporária da run dentro do livro, com `settings`
gerado pelo motor); o revisor de ato e o segundo leitor só leem.

Timeout por papel, contado só depois de obter a vaga: 20 min (45 min na
revisão de ato e no segundo leitor).

## Espera de cota, repetição e retomada

Três mecanismos distintos, não confundir:

1. **Cota esgotada (429).** A run não falha: ela dorme com `step.waitForEvent`
   no Inngest. Se a CLI informa quando a cota volta (`resetsAt` ou texto
   tipo `resets 6:50am (America/Sao_Paulo)`), acorda nessa hora + 2 min;
   senão, backoff de 15 min dobrando até 2 h (horário no passado ou a mais
   de 8 dias cai no backoff). Cada espera conta como uma tentativa, até 24
   (`PLOT_COTA_TENTATIVAS`). O fim da espera fica em `aguardandoCota` nas
   rotas GET, com a origem (`resetsAt`, `texto` ou `backoff`). Se a cota
   voltar antes da hora prevista, `POST /plot/cota/liberar` com
   `{"cli":"claude"}` (o padrão) acorda as runs na hora, sem cancelar
   nada, e responde 202 com `runsAguardando`.
2. **Desligamento do motor.** Ao receber SIGTERM/SIGINT, o motor fecha a
   conexão do Inngest, aborta as chamadas em curso com um erro próprio e
   o middleware de repetição faz esse step terminar como retentável: o
   Inngest o repete quando o motor volta. Todo outro erro falha a run de
   vez. Se o servidor Inngest também caiu, a fila local pode se perder e a
   run fica órfã (ver item 3).
3. **Run órfã e retomada automática.** Run local `em_execucao` com a run
   do Inngest morta (404, `FAILED`/`CANCELLED`, ou desligamento sem
   repetição em 75 s — `PLOT_PRAZO_RUN_ORFA_MS`): `POST .../retomar` cancela
   a zumbi no Inngest e retoma com o mesmo `sessaoId`, reaproveitando os
   recibos. Dentro do prazo ou com a run viva, a retomada recusa com 409.
   Na esteira do livro, falha técnica ou de formato de sub-run (não conta
   suspensa, não cancelamento, não 429) ainda ganha retomada automática:
   espera de 2 min e até 2 retomadas por sub-run, registradas em
   `retomadasAutomaticas`. Se alguém retoma a sub-run à mão nessa espera,
   a esteira não a invoca de novo: espera o fim dela (de 10 em 10 min, até
   12 h) e segue pelo desfecho.

Conta suspensa ou login recusado (401/403 de qualquer CLI) grava uma
marca em `plot_indisponibilidade` e nenhuma chamada nova abre processo
para aquela CLI até `POST /plot/limpar-indisponibilidade`. A exceção é o
segundo leitor (`agy`): ele nunca grava nem consulta a marca — cada ato o
tenta de novo e conclui sem ele se faltar cota.

Antes de rodar, o motor pode recusar a pasta de dados: `PLOT_DADOS_DIR` é
obrigatória (sem padrão) e, se `PLOT_PASTA_DE_DADOS_PROIBIDA` estiver
definida, qualquer caminho dentro dela (resolvendo symlinks) é recusado na
inicialização. Sirva para impedir que este motor use, por engano, a pasta
de dados de outro motor instalado na mesma máquina.

## Onde cada coisa mora

| Coisa | Onde |
|---|---|
| Livros | `$PLOT_LIVROS_DIR/<livro>/` — uma pasta (repositório git) por livro |
| Banco do motor | `$PLOT_DADOS_DIR/plot-motor.db` (SQLite, WAL) |
| Estado do servidor Inngest | armazenamento local do `inngest-cli start` |
| Rascunhos de capítulo | `<livro>/rascunhos/<capitulo>/rodada-NN.md` |
| Pareceres | `<livro>/pareceres/<capitulo>/`, `<livro>/pareceres/atos/<ato>.md` |
| Manuscrito aceito | `outputPath` declarado no `livro.json` |
| Memória do livro | `<livro>/continuidade.json` + índice FTS5 no banco do motor |

## Segurança local

Os dois processos escutam apenas em `127.0.0.1` (app 4112, Inngest 8288,
gateway 8289). Todas as rotas `/plot/*` exigem `Host: 127.0.0.1:4112`
(`localhost` não vale), recusam `Origin` diferente de
`http://127.0.0.1:4112` com 403 e exigem `Content-Type: application/json`
nas escritas com 415. As variáveis `INNGEST_*` são removidas do ambiente
do processo para nunca chegarem às CLIs filhas. Não há login: trate a
máquina como fronteira.
