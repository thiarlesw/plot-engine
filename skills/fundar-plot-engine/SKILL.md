---
name: fundar-plot-engine
description: "Usar para preparar um livro já concebido e planejado pelo autor para o Plot Engine, ou rodar seus capítulos: que arquivos criar (VOZ, CANON, plano por capítulo, livro.json), o que cada um faz para o escritor, e git. Não concebe nem planeja o romance: organiza o planejamento existente para o motor executar."
version: 5.0.0
license: Apache-2.0
---

# Preparar um livro para o motor escrever os capítulos que você planejou

O motor é este repositório (Plot Engine; operação em `docs/operacao.md`). Esta skill não substitui a concepção e o planejamento do romance: transforma o planejamento que já existe numa estrutura de arquivos que o motor executa. O motor não sabe como a prosa do seu livro soa: quem diz isso são os arquivos do livro. O escritor é o Claude Opus trabalhando como agente: lê o dossiê do capítulo, abre sob demanda os outros arquivos do livro e os capítulos já aceitos, escreve o capítulo num arquivo, relê e corrige. Depois auditores conferem fato e voz.

O que você entrega ao motor é pouco e precisa ser bom: **uma VOZ que mostra, um CANON que fixa, um plano por capítulo com matéria suficiente e o `livro.json` que aponta tudo.** Lista longa de proibições não faz prosa boa; trecho de prosa bom faz.

## 1. Os arquivos, e o que cada um faz para o escritor

| Arquivo | O que é | O que faz para o escritor |
|---|---|---|
| `VOZ.md` (um por narrador, se houver mais de um) | Retrato curto de como o narrador conta: o que ele repara, como pensa, o registro, o ritmo. **E 3 a 5 trechos de prosa dele**, em citação Markdown (linhas com `>`), de 8 palavras ou mais cada | É o ouvido. Os trechos valem mais que qualquer regra: o escritor mira neles. Sem trecho, o motor avisa |
| `CANON.md` | Os fatos que não se inventam: nomes, idades, lugares, datas, regras do mundo, quem sabe o quê. Fichas dos personagens numa seção cujo título tenha "personagens", "elenco", "characters", "cast" ou "dramatis", com o nome em negrito no começo do item (`- **Remi** ...`) | Impede o escritor de inventar fato. O auditor factual confere contra ele. A seção de personagens liga os ecos entre capítulos |
| Plano de cada capítulo (uma seção por capítulo no mapa, ou um arquivo por capítulo) | O que acontece, por quê, quem sabe o quê ao começar e ao terminar, o estado no fim, onde o capítulo pesa | Diz o que acontece. A VOZ diz como |
| Batidas do capítulo (opcional, `planejamento/batidas/<ID>.md` ou o caminho que o `livro.json` declarar) | Os movimentos físicos da cena, na ordem, com o que muda em cada um e o que precisa aparecer | Dá matéria para o tamanho pedido. Capítulo de 3.000 palavras com 800 de plano sai em resumo; o motor avisa quando o plano tem menos da metade do mínimo da faixa |
| `livro.json` | Aponta os arquivos acima, capítulo por capítulo | É o único arquivo que o motor lê por conta própria |

Não precisa: lista de palavras proibidas, pares ERRADO/CERTO, regras de ritmo por contagem. Se o livro tem uma regra que é dele (uma escolha de pontuação, um tabu do narrador), ela cabe numa linha da VOZ.

Exemplo de trecho na VOZ:

```markdown
## Como ele conta

> Eu tinha empurrado o portão às cinco em ponto, o portão tinha rangido comprido, e a Dora, sem tirar os olhos da página, tinha levantado o indicador.
```

Trecho vem de capítulo aceito ou de prosa que o autor escreveu ou escolheu. Nunca invente trecho na fundação. No livro 2 de uma série, os trechos saem dos capítulos aceitos do livro 1.

## 2. A pasta do livro

O livro fica em `$PLOT_LIVROS_DIR/<livro>/`, raiz de um repositório git com o primeiro commit feito (o motor faz um commit a cada capítulo aceito). O nome da pasta é o id do livro: letras sem acento, números, `.`, `_` e `-`.

```
<livro>/
├── livro.json
├── CANON.md
├── VOZ.md
├── planejamento/       mapa, cenas, batidas, ledger, regras: o que o autor planejou
├── manuscrito/         capítulos aceitos (o outputPath de cada um)
├── rascunhos/          o motor grava
├── pareceres/          o motor grava
└── continuidade.json   o motor grava ao aceitar
```

O plano vem do autor, planejado antes (concepção e arquitetura narrativa do livro). Esta skill organiza o que já foi planejado; não escreve prosa nem plano.

## 3. O `livro.json`

```json
{
  "language": "pt-BR",
  "voice": [ { "path": "VOZ.md" } ],
  "planning": [ { "path": "planejamento/REGRAS-DO-LIVRO.md", "papel": "rules" } ],
  "chapters": [
    {
      "id": "P01",
      "order": 1,
      "title": "Título do capítulo",
      "pov": "Remi",
      "wordRange": { "min": 3200, "max": 4000 },
      "intimate": false,
      "plan": [
        { "path": "planejamento/MAPA-DE-CAPITULOS.md", "section": "### Capítulo 01 (P01)" },
        { "path": "planejamento/LEDGER.md", "section": "### Capítulo 01 (P01)", "papel": "ledger" }
      ],
      "voiceRefs": [ { "path": "voz/VOZ-REMI.md" } ],
      "outputPath": "manuscrito/capitulo-01.md"
    }
  ],
  "pessoas": [ { "id": "remi", "nome": "Remi", "apelidos": ["Re"] } ]
}
```

- **`language`**: o idioma da prosa (`pt-BR`, `en-US`...). O motor escreve e audita nele.
- **`voice`** e **`planning`**: o que vale para todo capítulo (VOZ geral, regras do livro, concepção).
- **`wordRange`**: decisão do autor. O escritor recebe o máximo como sugestão; o motor nunca aceita abaixo do mínimo e aceita até 40% acima do máximo.
- **`pov`**: o nome do narrador como está no CANON. O primeiro capítulo de cada narrador para para você ler antes de o motor seguir sozinho, porque ele vira a referência dos seguintes. `"calibracaoPorNarrador": false` no `livro.json` desliga essa pausa.
- **`intimate: true`**: o capítulo passa pela etapa de intimidade, que edita só as cenas íntimas.
- **Recorte**: `section` (título Markdown exato, recorta até o próximo título do mesmo nível) ou `lines` (`{"start": 10, "end": 42}`; muda quando o arquivo muda, o motor avisa). Sem recorte, entra o arquivo inteiro.
- **`papel`**: diga ao motor o que o arquivo é. `"ledger"` (promessas e pagamentos; o escritor não recebe, o auditor sim) e `"rules"` (regras do livro; o auditor de voz recebe). Sem papel, o arquivo vai a todos como plano.
- **`beatsPath`**: caminho das batidas do capítulo, se não for `planejamento/batidas/<ID>.md`.
- **`titulosDeVozSoParaRevisao`**: títulos de seções da VOZ que são só para o auditor (listas de vigilância); o escritor não as recebe.
- **`baseFormal`**: `{ "pontoEVirgula": false, "travessaoInciso": false }` libera o que o livro usa. Sem declarar, os dois são proibidos.
- **`styleSamples`** e **`reviewRefs`**: trechos de prosa de referência e material só de revisão.
- **`atos`** (`[{ "id": "parte-1", "titulo": "...", "ultimoCapitulo": "P08" }]`, um por parte do mapa): **sem ele não há revisão de ato**, e é ela que lê os capítulos em sequência, corrige erro e repetição entre capítulos (Claude Opus e, se o `agy` tiver cota, um segundo leitor) e escreve a carta que o escritor recebe nos capítulos seguintes. Tire os atos das partes do plano; livro sem partes, a cada 6 a 8 capítulos.
- **`pessoas`**, **`lembretes`**, **`lembretesIntencionais`**: avisos de fio parado e personagem ausente.
- **`outputPath`**: um `.md` por capítulo, fora de `.git/`, `rascunhos/` e `pareceres/`.

## 4. Livro com capítulos já escritos

Todo capítulo cujo `outputPath` existe conta como aceito: o escritor lê o final dele e pode abrir os anteriores. Fatos e fios que os próximos capítulos precisam e que não estão no `continuidade.json` vão para o CANON.

**Livro de série:** o motor não lê fora da pasta do livro. O que vem do livro anterior (segredos, promessas, pontas soltas) entra no CANON do livro novo.

## 5. Conferir antes de rodar

Ao iniciar, o motor confere o plano sem chamar modelo. **Bloqueia** quando falta arquivo, seção ou git. **Avisa** quando a VOZ não tem trecho de prosa, quando sobrou `[TODO` na VOZ ou no CANON, quando o plano do capítulo é raso para o tamanho, quando o capítulo anterior não tem manuscrito, ou quando um recorte por linhas pode ter mudado. Aviso não impede, mas cada um custa prosa: resolva antes.

## 6. Rodar

A operação é pelos comandos de `docs/operacao.md`: sobe o Inngest e o motor e dispara o livro inteiro com `POST /plot/livros`. O motor escreve, audita e revisa; achado de fato reescreve, achado de voz que sobra fica como pendência para você. Você lê o rascunho e decide: aceitar (grava o manuscrito, a continuidade e o commit), nova rodada com nota, ou descartar.

## 7. Acompanhar a esteira enquanto o livro roda

O motor roda sozinho; o Claude no chat é o leitor que confere cada capítulo aceito e conserta o motor quando um defeito se repete. Comandos e estados em `docs/operacao.md`.

**Onde está cada coisa**
- Estado da esteira: `curl -s http://127.0.0.1:4112/plot/livros/<livro> | jq '{estado, aceitos: .progresso.capitulosAceitos[-1], sub: .subrunAtiva.capitulo, subEstado: .subrunAtiva.estado}'`.
- Capítulo aceito: o `outputPath` (ex.: `manuscrito/capitulo-11.md`). Primeiro rascunho do escritor: `rascunhos/<ID>/rodada-00.md`. Achados dos auditores: `pareceres/<ID>/rodada-*.json` (`id` `F-` é fato, `V-` é voz).
- Revisão de ato: `pareceres/atos/<ato>.md` (Claude) e `pareceres/atos/<ato>-segundo-leitor.md` (agy, quando houve cota), cada um com a seção `## Carta ao escritor`; as duas cartas entram juntas no dossiê dos capítulos seguintes.
- Custo de um capítulo: `GET /plot/livros/<livro>/consumo` (tokens e custo informados pelas CLIs, por capítulo e papel).

**Vigiar sem gastar:** um laço só, consultando o estado a cada 60 s e avisando quando muda ou para (`pausado`, `concluido`, `falhou`, `cancelado`, `esperando_autor`). Nada de vários vigias, suíte de testes ou subagentes em paralelo com a esteira: o PC tem 15 GB e o motor já abre o `claude`.

**A cada capítulo aceito**
1. Ler o capítulo inteiro. Ler é o trabalho; a medição só aponta onde olhar.
2. Medir: palavras contra a `wordRange` (`wc -w`), custo, e os moldes que o livro já mostrou repetir (por exemplo, um molde concreto do livro: conte com `rg -o '<molde>' <arquivo> | wc -l`).
3. Conferir com `rg` no CANON e nos capítulos anteriores os fatos que o capítulo retoma (datas, contas de dias, objetos, nomes, quem chama quem de quê).
4. Conferir a fala dos personagens de apoio contra a VOZ (língua, registro), não só a do narrador.
5. Relatar ao autor começando pela voz: o que está vivo, com citação curta; o que falhou; o número. Sem tabela.

**Quando agir**
- Erro de fato ou de continuidade num capítulo: o motor corrige sozinho com os auditores; se passou, a revisão do ato é quem corrige com o livro à vista. Não editar prosa aceita na mão.
- Defeito que se repete e que o motor deveria pegar (ex.: um auditor que não confere algo): pedir pausa (`POST /plot/livros/<livro>/pausar`, para entre capítulos), corrigir o motor com teste, `npm run -s build`, reiniciar os serviços e `POST .../retomar`. Cada mudança passa por "melhora a prosa?" e não põe nome de livro nem de idioma no motor.
- Molde que atravessa capítulos (tique, abertura repetida): é da revisão do ato e da carta; conferir depois do ato se a carta o nomeou e se as correções aplicadas o trataram.
- Só vai ao autor o que é gosto, rumo ou custo. Erro objetivo e ajuste técnico, o motor resolve.

**Depois de uma queda do PC:** ver a seção de queda do host em `docs/operacao.md` (cancelar a esteira e disparar de novo).

## 8. Checklist

- [ ] Pasta em `$PLOT_LIVROS_DIR/<livro>/`, git com primeiro commit.
- [ ] `language` confirmado com o autor.
- [ ] VOZ de cada narrador: retrato curto e 3 a 5 trechos de prosa em `>`, nenhum inventado.
- [ ] CANON com os fatos e a seção de personagens, sem `[TODO`.
- [ ] Plano de cada capítulo com matéria para o tamanho (batidas quando o mapa é curto).
- [ ] `livro.json`: `wordRange`, `pov`, `intimate`, `atos`, recortes que existem, `papel` do ledger e das regras, `outputPath` único.
- [ ] Conferência do motor sem bloqueio e com os avisos resolvidos.
- [ ] Tudo commitado antes do primeiro capítulo.
