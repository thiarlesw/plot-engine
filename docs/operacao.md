# Operação

Comandos curtos para rodar o motor no dia a dia. Todas as rotas abaixo
exigem `Host: 127.0.0.1:4112` (não use `localhost`), `Content-Type:
application/json` nas escritas e escutam só em loopback. O painel do
Inngest (runs, traces e passos) fica em `http://127.0.0.1:8288`.

## Subir, verificar e parar

```sh
npm run inngest   # terminal 1: servidor Inngest local (8288; gateway connect 8289)
export PLOT_LIVROS_DIR=/caminho/para/a/pasta-dos-livros
export PLOT_DADOS_DIR=/caminho/para/fora-dos-livros
npm start         # terminal 2: app em 127.0.0.1:4112

curl -s http://127.0.0.1:4112/plot/saude
# {"ok":true,...,"inngest":"http://127.0.0.1:8288","conexaoInngest":"ACTIVE"}
```

Depois de mudar código TypeScript, `npm run build` antes de reiniciar.
Sem `PLOT_DADOS_DIR` e `PLOT_LIVROS_DIR` o motor não sobe. Chaves locais
do Inngest (`INNGEST_SIGNING_KEY`/`INNGEST_EVENT_KEY`) são opcionais: sem
elas (ou com `INNGEST_DEV=1`) o cliente opera em modo dev local.

Não pare o motor com run em execução sem conferir antes:

```sh
curl -s "http://127.0.0.1:4112/plot/runs?estado=em_execucao"
curl -s http://127.0.0.1:4112/plot/runs
```

## Livro inteiro

```sh
curl -s -X POST http://127.0.0.1:4112/plot/livros \
  -H 'content-type: application/json' -d '{"livro":"<livro>"}'
# HTTP 202, estado "reservada"

curl -s "http://127.0.0.1:4112/plot/livros/<livro>"   # progresso + sub-run ativa
curl -s -X POST "http://127.0.0.1:4112/plot/livros/<livro>/pausar" \
  -H 'content-type: application/json' -d '{}'          # para no próximo ponto seguro
curl -s -X POST "http://127.0.0.1:4112/plot/livros/<livro>/retomar" \
  -H 'content-type: application/json' -d '{}'          # retoma pausada/falhada/cancelada/órfã
```

A esteira confere o livro inteiro antes da primeira chamada paga, escreve
os pendentes em ordem (modo autônomo), aplica as revisões de ato ao fechar
cada ato, passa pelo portão final e fecha com
`manuscrito/LIVRO-COMPLETO.md` e `RELATORIO-FINAL.md`, com o commit final no git do livro. Se um
capítulo parar esperando o autor (`esperando_autor`), decidir nele faz a
esteira seguir sozinha para os capítulos seguintes.

Estados de run: `reservada`, `em_execucao`, `esperando_autor`, `pausado`,
`concluido`, `descartado`, `falhou`, `cancelado`, `expirada`. Quando a run
está dormindo por cota, `aguardandoCota {ate, origem}` aparece nas rotas
GET — não é travamento.

## Capítulo avulso e decisão do autor

```sh
curl -s -X POST http://127.0.0.1:4112/plot/capitulos \
  -H 'content-type: application/json' \
  -d '{"livro":"<livro>","capitulo":"P01"}'           # supervisionado (padrão)
# {"livro":"<livro>","capitulo":"P01","modo":"autonomo"}  # autônomo
```

Um livro só tem uma run ativa por vez (capítulo ou esteira); a segunda
volta HTTP 409 em português. Em `esperando_autor`, o campo `espera` traz
capítulo, veredito, pendências, palavras e faixa; rascunhos ficam em
`rascunhos/<capitulo>/rodada-NN.md` e pareceres em `pareceres/<capitulo>/`.

```sh
curl -s -X POST http://127.0.0.1:4112/plot/decidir \
  -H 'content-type: application/json' \
  -d '{"livro":"<livro>","decisao":"aceitar"}'        # grava manuscrito + continuidade + commit
# "nova-rodada" com "nota" (até 4000 caracteres) revisa e reaudita
# "descartar" encerra sem manuscrito nem commit
```

## Retomar, cancelar, revisão de ato, conta suspensa

```sh
curl -s -X POST "http://127.0.0.1:4112/plot/runs/<runId>/retomar" \
  -H 'content-type: application/json' -d '{}'   # reaproveita recibos válidos já pagos
curl -s -X POST "http://127.0.0.1:4112/plot/runs/<runId>/cancelar" \
  -H 'content-type: application/json' -d '{}'   # propaga ao Inngest e, no livro, à sub-run

curl -s -X POST http://127.0.0.1:4112/plot/revisoes-de-ato \
  -H 'content-type: application/json' \
  -d '{"livro":"<livro>","ato":"ato1","aplicar":true}'  # "ato":"livro" = livro inteiro

curl -s -X POST http://127.0.0.1:4112/plot/limpar-indisponibilidade \
  -H 'content-type: application/json' -d '{"cli":"claude"}'  # ou "agy"
```

Run órfã depois de queda do host: a retomada recusa se a run ainda estiver
viva no Inngest ou dentro do prazo de reconciliação (75 s,
`PLOT_PRAZO_RUN_ORFA_MS`); espere e tente de novo. Se a esteira do livro
ficar `em_execucao` sem chamada viva (o Inngest também caiu), cancele a run
do livro (`POST /plot/runs/<runId>/cancelar`) e dispare `POST /plot/livros`
de novo: ela pula os capítulos aceitos e os atos já revisados e recomeça o
capítulo interrompido do zero.

Parar o motor no meio de uma chamada paga não falha a run: o passo aborta
como retentável e o Inngest o repete quando o motor volta (com o servidor
Inngest de pé). Cancelar durante a gravação final é idempotente na
retomada: sem CLI nova e sem commit duplicado.

## Testes

```sh
npm run typecheck   # tsc --noEmit
npm run test:unit   # unidade: sem portas, sem modelo (CLIs falsas)
npm test            # integração: sobe Inngest (8288) e app (4112) com CLIs falsas
```

A suíte de integração reconstrói `dist/` e exige 4112 e 8288 livres — a
guarda aborta se alguma porta já responder (por exemplo, um motor seu
rodando). Pare o motor antes de rodar `npm test`.

## Variáveis de ambiente

| Variável | Efeito |
|---|---|
| `PLOT_LIVROS_DIR` | Pasta que contém um repositório git por livro (obrigatória) |
| `PLOT_DADOS_DIR` | Pasta do banco do motor, fora dos livros (obrigatória, sem padrão) |
| `PLOT_PASTA_DE_DADOS_PROIBIDA` | Pasta que o motor recusa como `PLOT_DADOS_DIR` (opcional) |
| `PLOT_COTA_TENTATIVAS` | Esperas por cota antes de desistir (padrão 24) |
| `PLOT_PRAZO_RUN_ORFA_MS` | Prazo para declarar run órfã após desligamento (padrão 75 s) |
| `INNGEST_SIGNING_KEY` / `INNGEST_EVENT_KEY` / `INNGEST_BASE_URL` / `INNGEST_DEV` | Chaves e endereço do servidor Inngest local |
| `PLOT_ENSAIO_DIR` | Livro de ensaio externo opcional, só para os casos pulados de `tests/memoria.test.ts` |

Modelo completo em [`.env.example`](../.env.example).
