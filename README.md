# Plot Engine

[English](README.en.md)

**O motor que termina livros.**

Você planeja o romance. Ele escreve, confere, corrige e lembra — do
capítulo 1 ao último, sem perder o fio.

Todo autor que já tentou escrever um livro com IA conhece a cena: o
capítulo 3 sai bonito, o capítulo 9 esquece que a irmã do protagonista
morreu, e no capítulo 14 todo mundo fala igual. A culpa não é do modelo
ser fraco. É de ninguém estar cuidando do livro como um todo.

O Plot Engine cuida. Ele não é um prompt esperto nem um chat com
memória: é uma linha de produção literária inteira, com escritor,
auditores, revisor, leitor de ato, memória e recibo de tudo, rodando no
seu computador. Você entrega o plano, a voz do narrador e os
fatos que não podem mudar. Ele escreve capítulo por capítulo, manda cada
um para leitores que não o escreveram, corrige só o que estiver errado,
guarda o que aconteceu e faz commit no git do seu livro. Quando termina,
entrega o manuscrito inteiro e uma lista honesta do que ainda é decisão
sua.

Tudo roda na sua máquina, com as CLIs de assinatura que você já paga
(`claude`, e o `agy` se quiser um segundo par de olhos). Não há conta de
API correndo por token: o limite é a cota da assinatura, e quando ela
acaba o motor simplesmente dorme até ela voltar.

> O romance continua sendo seu. A história, os personagens, o rumo: tudo
> isso vem de você. O Plot Engine cuida do que costuma afundar um livro
> longo — a continuidade, a voz que escorrega, o erro que ninguém viu.

---

## A vida de um capítulo

Imagine um livro pequeno: Nina trabalha há doze anos na livraria da Dora,
e no armário do fundo há uma caixa que ninguém abre. (Esse livro existe,
inventado, em [`exemplos/livro-minimo/`](exemplos/livro-minimo/).)

**Antes de gastar um centavo de cota,** o motor lê o `livro.json`, abre
cada arquivo que ele aponta e confere se o plano do capítulo existe, se a
voz tem trechos de verdade para o escritor ouvir, se o plano tem matéria
para o tamanho pedido. Se algo falta, ele para e diz o quê, em português.

**Depois monta o dossiê:** a voz da Nina, o cânone da livraria, o plano do
capítulo, o que já aconteceu até ali, quem sabe o quê, os fios que estão
abertos, trechos de capítulos anteriores em que a caixa ou a Dora já
apareceram, e o final do capítulo anterior para a cena começar de onde
parou.

**O escritor entra na pasta do livro** como um agente com a porta quase
toda trancada. Ele pode reler os capítulos já aceitos, mas não os
próximos, nem o plano dos próximos. Escreve o capítulo de hoje sem espiar
o de amanhã. A cada vez que grava o rascunho, recebe a contagem de
palavras e a faixa pedida.

**Aí o texto vai para quem não o escreveu.** Uma peneira de código procura
as manias de prosa de máquina. O auditor factual confere se a Dora não
ganhou dez anos, se a chave ainda está na gaveta, se a Nina não sabe algo
que não viu. O auditor de voz confere se a Nina ainda soa como a Nina no
último parágrafo, e não só no primeiro. Cada problema vem com a frase
exata que o prova, e o motor confere a citação.

**O revisor não reescreve o capítulo.** Ele troca o trecho errado pelo
certo, e só ele. Depois, uma nova leitura confirma que a correção entrou e
não quebrou o parágrafo vizinho.

**Você decide.** Aceita, pede outra rodada com uma nota, descarta, ou
entrega uma cópia que você mesmo editou. No modo autônomo, o motor aceita
sozinho o que passou limpo e está no tamanho, e só para quando chega num
assunto que é seu.

**No aceite,** um registrador lê o texto final e anota o que mudou na
história, sempre com a frase que prova. O capítulo vira um commit. O
próximo capítulo já nasce sabendo de tudo isso.

E quando o primeiro ato fecha, alguém lê todos os capítulos em sequência.

---

## Leitores em camadas

Pedir a um modelo "revise meu capítulo" costuma dar em prosa lixada, sem
aresta, sem voz. Aqui ninguém revisa no escuro: cada leitor olha para uma
coisa só, e todo apontamento chega com a frase que o prova. Sem prova,
não vale.

**O auditor factual** é o leitor desconfiado. Confere o plano, o cânone, a
cronologia, as contas de dias e horas, onde cada objeto está e o que cada
personagem sabe naquele instante. Se uma virada da história depende de uma
saída que o próprio texto ofereceu e o personagem ignorou, ele aponta.

**O auditor de voz** é o ouvido do livro. Confere registro, ritmo e a fala
de cada personagem contra a VOZ. E tem três presas favoritas, que ele
nunca deixa passar:

- **recitação** — o narrador lendo a própria ficha em voz alta ("eu sempre
  fui assim…");
- **deriva de registro** — o capítulo que começa com a voz certa e termina
  soando como qualquer um;
- **tique de ficha** — aquele traço do personagem repetido até virar piada.

Fora essas, ele tem um teto: no máximo seis achados obrigatórios por
capítulo. Um leitor que aponta vinte coisas não está ajudando, está
apagando o livro.

**A revisão de ato** é o leitor que ninguém costuma ter. Lê o trecho
inteiro, capítulo após capítulo, e enxerga o que nenhum capítulo isolado
mostra: o arco que não andou, a promessa esquecida, a mesma imagem
aparecendo em quatro capítulos seguidos. Corrige o que é erro e escreve
uma **carta ao escritor**, que os próximos capítulos recebem: o que levar
adiante, o que parar de repetir.

**O segundo leitor** vem de outra família de modelo, o `agy`. Lê o mesmo
ato depois das correções, porque um modelo não vê os próprios vícios. Se
ele não estiver disponível, o livro segue sem ele.

**No fim,** uma leitura do livro inteiro decide se ele fecha limpo.

### Contra o cheiro de máquina

O anti-IA do Plot Engine não é um detector. É ofício.

- **A peneira** é código puro, de custo zero: caça o ar-condicionado que
  zumbe em toda cena, os bipes, a maçaneta, os "não era medo, era alívio",
  os "não só X, mas Y", a mesma palavra concreta voltando três vezes, os
  "quase" e "talvez" empilhados. Vira pista para o auditor de voz.
- **O auditor de voz** pega o que sobrevive a qualquer reescrita de
  superfície: o narrador que se explica, a voz que desbota, o tique.
- **A estrutura** faz o resto: quem escreve nunca é quem julga, a revisão
  de ato caça os moldes que se repetem entre capítulos, e o segundo leitor
  tem outros vícios, então vê os do primeiro.

Detector externo de IA não aprova nem reprova nada aqui. Classificador de
autoria é indício, e prosa se julga lendo.

---

## Um livro que se lembra de si mesmo

A memória é o que separa um livro de uma pilha de capítulos.

Depois de cada aceite, o **registrador** anota fatos, fios, promessas,
compromissos com data e quem ficou sabendo do quê — cada item com a frase
do texto que o prova. Fato que o seu cânone não tinha vai para
`fatos-novos.md`, e só você decide se ele sobe para o `CANON.md`.

Com isso, o motor monta para cada capítulo novo cinco páginas de memória:
o **repertório** de gestos e imagens que já voltaram, a **linha do
tempo**, **quem sabe o quê**, os **fios e promessas em aberto** e os
**acordos já ditos**. Um índice de busca por parágrafo traz **ecos** dos
capítulos anteriores em que aqueles personagens e aquelas coisas já
apareceram. E há **lembretes**: um fio parado há capítulos demais, um
personagem que sumiu sem explicação.

---

## O que ele aguenta sozinho

Um livro leva horas. Nesse tempo, a cota acaba, a luz cai, o modelo
responde torto. Você pode ir dormir: o Plot Engine foi feito para não te
acordar por bobagem e para nunca pagar duas vezes pela mesma chamada.

- **A cota acabou?** A run dorme no Inngest até a hora em que a própria CLI
  disse que a cota volta, e segue. Sem horário, espera de 15 minutos a 2
  horas, crescendo.
- **O PC desligou no meio de uma chamada?** O passo é repetido quando o
  motor volta, e a chamada que já tinha sido paga não é paga de novo: cada
  chamada vira um recibo.
- **O servidor também caiu?** A retomada percebe a run órfã, cancela o que
  ficou zumbi e continua com os mesmos recibos.
- **O modelo respondeu fora do formato?** Recebe a própria resposta de
  volta com o erro apontado e conserta só a forma, sem perder o que tinha
  achado.
- **Capítulo curto?** Até duas expansões e até duas reescritas do zero,
  sempre dentro da faixa que você definiu.
- **Conta suspensa?** Ele para de chamar aquela CLI até você liberar.

## E o que ele faz questão de te perguntar

- O **primeiro capítulo de cada narrador**, porque ele vira a régua da voz
  dos próximos.
- Tudo o que é **gosto, rumo ou custo**.
- No fim, o **`RELATORIO-FINAL.md`**: cada frase que as revisões mudaram
  depois do aceite do capítulo, riscos e escolhas de gosto que as
  revisões levantaram, achados opcionais que ficaram em aberto, fatos novos
  para o cânone, avisos de tamanho.

---

## Para quem escreve e para quem publica

**Cada decisão deixa rastro.** Cada capítulo aceito é um commit. Cada
rodada tem rascunho e parecer gravados dentro do livro. Dá para saber o
que mudou, quando, e por quê — inclusive o que o motor quis mudar e não
mudou.

**A voz é do livro, não do modelo.** O escritor mira nos trechos reais que
você colocou na VOZ, e a primeira leitura de cada narrador é sua.

**O cânone é protegido.** Nada entra nele sem você, e contradizer o cânone
é sempre um erro a corrigir.

**O custo é visível.** Uma rota soma tokens e custo informados pelas CLIs,
por capítulo e por papel.

**O tamanho é respeitado.** O motor nunca aceita um capítulo abaixo do
mínimo que você pediu.

---

## O que você traz

O Plot Engine começa onde o planejamento termina.

1. **Conceber e planejar** é seu: premissa, personagens, conflitos, arcos,
   o que acontece em cada capítulo.
2. **Preparar para o motor** é organizar isso em poucos arquivos. A skill
   [`fundar-plot-engine`](skills/fundar-plot-engine/SKILL.md) guia esse
   passo, sem inventar nada da história.
3. **Executar** é com ele.

Os arquivos são poucos e precisam ser bons:

- **`VOZ.md`** — um retrato curto de como o narrador conta e **três a cinco
  trechos de prosa dele**, em citação. Trecho bom vale mais do que qualquer
  lista de regras.
- **`CANON.md`** — os fatos que não se inventam, com uma seção de
  personagens.
- **Um plano por capítulo** — o que acontece, por quê, quem sabe o quê no
  começo e no fim.
- **`livro.json`** — o mapa que liga tudo: arquivos, faixa de palavras,
  quem narra, se tem cena íntima, onde cada ato termina.
- **Git** — a pasta do livro é um repositório, com o primeiro commit feito.

Exemplo completo, inventado, que passa na conferência:
[`exemplos/livro-minimo/`](exemplos/livro-minimo/). O formato em detalhe:
[docs/formato-do-livro.md](docs/formato-do-livro.md).

---

## Quem faz o quê

Uma chamada de CLI por vez, em todo o motor. Fonte de verdade:
`src/livro/chamada.ts`.

| Papel | O trabalho | Modelo | Tempo máx. |
|---|---|---|---|
| Escritor | Escreve o capítulo dentro da pasta do livro, de porta quase toda trancada | `claude` opus, esforço alto | 20 min |
| Intimidade | Desenvolve só as cenas íntimas que o plano pede; edita, não reescreve | `claude` opus, médio | 20 min |
| Auditor factual | Plano, cânone, cronologia, ponto de vista, quem sabe o quê | `claude` sonnet, médio | 20 min |
| Auditor de voz | Voz, registro, ritmo, recitação, deriva, tique — com teto | `claude` opus, médio | 20 min |
| Revisor | Troca só o trecho apontado; o motor escolhe a força (leve, normal, forte) | `claude` opus, médio a alto | 20 min |
| Auditor de releitura | Confere se a correção de ato entrou sem estragar nada | `claude` sonnet, médio | 20 min |
| Revisor de ato | Lê o ato inteiro em sequência, só leitura, e escreve a carta | `claude` opus, alto | 45 min |
| Segundo leitor | O mesmo ato, outra família de modelo; nunca trava o livro | `agy` (`gemini-4-neon-high`) | 45 min |
| Registrador | Atualiza a memória do livro a partir do texto aceito | `claude` sonnet, médio | 20 min |

Cada papel em detalhe: [docs/papeis.md](docs/papeis.md).

---

## Por dentro, para quem gosta de motor

- **Inngest local com `connect`.** Três funções — `capitulo`,
  `revisao-de-ato`, `livro`. A app abre um WebSocket de saída e se
  registra sozinha.
- **Passos com nome e estado no SQLite.** Cada etapa é um `step.run`
  estável. O modo supervisionado encerra a run enquanto espera você e
  retoma com o mesmo id quando você decide — nenhum processo fica
  pendurado esperando.
- **Recibos.** Prompt exato, resposta bruta e consumo de cada chamada.
  Resposta inválida é marcada e nunca reaproveitada.
- **Validação depois de pagar, antes de gravar.** O JSON passa por Zod e por
  regras literárias — citação exata, prefixos, tetos — antes de virar estado.
- **Agentes cercados por permissão gerada.** O escritor não grava no livro,
  não lê o futuro, não lê rascunhos, pareceres nem o `.git`. O revisor de
  ato só lê. O segundo leitor roda em sandbox, sem escrita, comando, web
  nem MCP.
- **Hook de contagem.** O escritor vê as palavras do rascunho a cada
  gravação, sem ganhar acesso a shell.
- **Memória com FTS5,** por parágrafo, com e sem acento, separada por livro.
- **Só `127.0.0.1`,** com conferência de `Host` e `Origin` em toda rota.
- **73 arquivos de teste** com CLIs falsas, que não gastam cota: 55 de
  unidade e 18 de integração, que sobem Inngest e app de verdade.

A arquitetura toda: [docs/arquitetura.md](docs/arquitetura.md).

---

## Onde ele ainda não chega

- **Idioma.** Nasceu e foi testado em ficção em português brasileiro,
  narrada em primeira pessoa. O livro declara o idioma e o motor escreve e
  audita nele, mas a peneira anti-IA e a base formal ainda são de
  português.
- **Pressa.** Uma CLI por vez, sempre. Um livro leva horas, e sem cota ele
  espera. Sem assinatura, não há com o que escrever.
- **Autonomia.** Gosto, rumo e custo continuam com você, de propósito.
- **Rede.** É local e não tem login: a proteção é escutar só em
  `127.0.0.1`. Não exponha à internet.

---

## Primeiros passos

Você precisa de **Node.js 22** (`>=22.13.0`), **git** e da CLI **`claude`**
logada numa assinatura. O **`inngest`** vem junto. O **`agy`** é opcional.

```sh
npm ci
npm run build
```

Em dois terminais (as variáveis estão em [`.env.example`](.env.example)):

```sh
# Terminal 1: o Inngest local, com painel em http://127.0.0.1:8288
npm run inngest

# Terminal 2: o motor, em http://127.0.0.1:4112
export PLOT_LIVROS_DIR=/caminho/para/a/pasta-dos-livros
export PLOT_DADOS_DIR=/caminho/fora-dos-livros
npm start
```

```sh
curl -s http://127.0.0.1:4112/plot/saude
# {"ok":true,...,"conexaoInngest":"ACTIVE"}

curl -s -X POST http://127.0.0.1:4112/plot/livros \
  -H 'content-type: application/json' \
  -d '{"livro":"livro-minimo"}'
```

Use `127.0.0.1`, não `localhost`. O passo a passo da operação está em
[docs/operacao.md](docs/operacao.md).

### Rotas principais

| Rota | Para quê |
|---|---|
| `POST /plot/livros` | Escreve o livro inteiro, do zero ou de onde parou |
| `GET /plot/livros/:livro` | Onde está, o que está escrevendo, se está esperando cota |
| `GET /plot/livros/:livro/consumo` | Tokens e custo por capítulo e por papel |
| `POST /plot/livros/:livro/pausar` · `/retomar` | Pausa no próximo ponto seguro; retoma |
| `POST /plot/capitulos` | Um capítulo só, supervisionado ou autônomo |
| `POST /plot/decidir` | `aceitar`, `nova-rodada` com nota, ou `descartar` |
| `POST /plot/revisoes-de-ato` | Revisão de um ato ou do livro inteiro |
| `GET /plot/runs` · `/plot/runs/:id` | O estado oficial de cada execução |
| `POST /plot/runs/:id/retomar` · `/cancelar` | Retoma com os recibos, ou cancela |
| `POST /plot/limpar-indisponibilidade` | Libera uma CLI depois de resolver a conta |
| `GET /plot/saude` | Se o motor e o Inngest estão conversando |

---

## Pequeno glossário

| Termo | O que é |
|---|---|
| Dossiê | Tudo o que o escritor e os auditores recebem sobre o capítulo |
| Achado | Um problema apontado por um auditor, sempre com a frase que o prova |
| Reauditoria | A leitura que confere a correção |
| Recibo | O registro de uma chamada paga, para nunca pagar duas vezes |
| Ato | Um trecho do livro que termina numa leitura em sequência |
| Carta ao escritor | O recado da revisão de ato para os próximos capítulos |
| Calibração | A pausa no primeiro capítulo de cada narrador |

---

## Documentação

| Arquivo | Para quê |
|---|---|
| [docs/arquitetura.md](docs/arquitetura.md) | Inngest, passos, recibos, cota, retomada |
| [docs/papeis.md](docs/papeis.md) | O que cada papel faz e não faz |
| [docs/formato-do-livro.md](docs/formato-do-livro.md) | `livro.json`, referências, atos, conferência |
| [docs/operacao.md](docs/operacao.md) | Subir, disparar, decidir, retomar, cancelar |
| [skills/fundar-plot-engine](skills/fundar-plot-engine/SKILL.md) | Preparar um livro planejado para o motor |

```sh
npm run typecheck   # tsc --noEmit
npm run test:unit   # unidade, sem portas, sem modelo
npm test            # tudo; precisa das portas 4112 e 8288 livres
```

Licença [Apache-2.0](LICENSE).
