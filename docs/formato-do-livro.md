# Formato do livro

O que o autor entrega ao motor, arquivo a arquivo. O esquema é validado
em código (`src/livro/livro.ts`); campo desconhecido é ignorado (o motor
não lê, por exemplo, executores declarados no JSON — modelo de cada papel
é do código).

## Estrutura da pasta

O id do livro é o nome da pasta. Ela precisa ser a **raiz de um
repositório git** (o primeiro commit feito): a conferência exige que o
toplevel do git seja exatamente a pasta do livro, e cada capítulo aceito
vira um commit nela.

```
<livro>/
├── livro.json          # o único arquivo que o motor lê por conta própria
├── CANON.md            # fatos que não se inventam
├── VOZ.md              # como o narrador conta (+ trechos de exemplo)
├── planejamento/       # mapa, cenas, batidas, ledger, regras (do autor)
├── manuscrito/         # capítulos aceitos (outputPath de cada um)
├── rascunhos/          # o motor grava (rodada-NN.md por capítulo)
├── pareceres/          # o motor grava (pareceres dos auditores e das revisões)
└── continuidade.json   # o motor grava ao aceitar cada capítulo
```

## O `livro.json`

```json
{
  "language": "pt-BR",
  "voice": [{ "path": "VOZ.md" }],
  "planning": [{ "path": "planejamento/REGRAS-DO-LIVRO.md", "papel": "rules" }],
  "chapters": [
    {
      "id": "P01",
      "order": 1,
      "title": "Título do capítulo",
      "pov": "Nome do narrador",
      "wordRange": { "min": 3200, "max": 4000 },
      "intimate": false,
      "plan": [
        { "path": "planejamento/MAPA.md", "section": "### Capítulo 01 (P01)" }
      ],
      "voiceRefs": [{ "path": "VOZ.md" }],
      "outputPath": "manuscrito/P01.md"
    }
  ],
  "atos": [{ "id": "parte-1", "titulo": "Parte um", "ultimoCapitulo": "P08" }],
  "pessoas": [{ "id": "nome", "nome": "Nome", "apelidos": ["Alcunha"] }]
}
```

Campos:

- **`language`** (obrigatório): idioma da prosa (`pt-BR`, `en-US`...). O
  motor escreve e audita nele. As peneiras mecânicas de estilo são de
  português.
- **`chapters`** (obrigatório, ao menos 1): cada um com `id` (letras,
  números, `.`, `_`, `-`), `order`, `wordRange {min, max}`, `plan[]` e
  `voiceRefs[]` (podem ser listas vazias se `voice`/`planning` globais
  cobrirem), e `outputPath`.
- **`pov`** (opcional): nome do narrador como está no CANON. O primeiro
  capítulo de cada narrador, no modo autônomo, espera o aceite do autor
  (calibração) — `"calibracaoPorNarrador": false` no nível do livro
  desliga.
- **`wordRange`**: decisão do autor. No autônomo o motor nunca aceita
  abaixo do mínimo e aceita até 40% acima do máximo; o escritor recebe o
  máximo como sugestão de tamanho, não como meta rígida.
- **`intimate`** (opcional, padrão `false`): o capítulo passa pela etapa
  de intimidade depois da escrita.
- **`sceneIds`** (opcional): marcadores de cena declarados no plano. Se
  declarados, cada um precisa aparecer no texto do plano do capítulo — a
  conferência bloqueia se faltar. Livro sem marcador não declara nada.
- **`voice` / `planning`** (opcionais): referências que valem para todo o
  livro (VOZ global, concepção, regras), lidas antes das do capítulo, sem
  repetição.
- **`atos`** (opcional): `[{id, titulo?, ultimoCapitulo}]`, um por parte
  do planejamento, em ordem crescente de capítulo, sem repetir. Sem atos
  só existe a revisão do livro inteiro. Tire os atos das partes do plano;
  em livro sem partes, a cada 6 a 8 capítulos.
- **`pessoas`, `lembretes`, `lembretesIntencionais`** (opcionais): elenco
  para os avisos de fio parado e personagem ausente, limiares desses
  avisos e os fios que o autor decidiu pausar de propósito.
- **`outputPath`**: um `.md` por capítulo, único no livro, dentro da
  pasta e fora de `rascunhos/`, `pareceres/`, `.git/`. O esquema recusa os
  arquivos que o motor mesmo controla (`livro.json`, `continuidade.json`,
  `CANON.md`, `fatos-novos.md`, `RELATORIO-FINAL.md`,
  `manuscrito/LIVRO-COMPLETO.md`).
- **`baseFormal`** (opcional): `{ "pontoEVirgula": bool, "travessaoInciso":
  bool }` libera o que o livro usa. Sem declarar, ponto e vírgula e
  travessão de inciso são proibidos pela base formal.
- **`titulosDeVozSoParaRevisao`** (opcional): títulos de seções da VOZ
  (listas de vigilância) que só o auditor de voz recebe; o escritor não
  as vê.
- **`beatsPath`** por capítulo (opcional): caminho das batidas; sem
  declaração vale `planejamento/batidas/<ID>.md` se existir.

## Referências: recorte e papel

Toda referência (`plan`, `voiceRefs`, `reviewRefs`, `styleSamples`,
`voice`, `planning`) é `{ path, section?, lines?, papel? }`, com caminho
relativo **dentro** da pasta do livro:

- `section`: título Markdown exato; recorta até o próximo título do mesmo
  nível ou acima.
- `lines`: `{ start, end }` 1-based inclusivo. Muda de lugar quando o
  arquivo muda — a conferência avisa.
- `section` e `lines` juntos são recusados pelo esquema.
- `papel`: papel que o próprio livro declara. Os que o motor conhece:
  `"ledger"` (promessas e pagamentos — o escritor não recebe, o auditor
  factual recebe) e `"rules"` (regras do livro; o auditor de voz recebe).
  Sem papel, a referência vai a todos como plano.

## VOZ e CANON

- **VOZ**: retrato curto do narrador (o que repara, como pensa, registro,
  ritmo) e **trechos de prosa em citação** (linhas com `>`), de 8+ palavras
  cada, vindos de capítulo aceito ou de prosa sua — nunca inventados na
  fundação. A conferência conta blocos de citação separados e avisa abaixo
  de dois. Sem trecho, o escritor não ouve como o narrador conta.
- **CANON**: fatos fixos e a seção de personagens (título com
  "personagens", "elenco", "characters", "cast" ou "dramatis", item com o
  nome em negrito no começo). É contra o CANON que o auditor factual
  confere, e a seção de personagens liga os ecos entre capítulos.
- Capítulo cujo `outputPath` já existe conta como aceito: o escritor lê o
  final dele e pode abrir os anteriores. Fatos de capítulos já escritos
  que o próximo precisa vão para o CANON do livro atual — o motor não lê
  fora da pasta do livro (livro de série: o que vem do anterior entra no
  CANON do novo).

## Conferência: bloqueios e avisos

Antes de qualquer chamada paga, o motor confere sem modelo
(`conferirLivro` para o livro inteiro, `conferirPlano` por capítulo):

**Bloqueia** (a run conclui `bloqueado` sem chamar CLI): `livro.json`
ausente ou inválido; capítulo fora do `livro.json`; pasta sem git próprio;
`CANON.md` ausente; arquivo declarado que não existe; seção declarada que
não existe; `sceneId` declarado que não aparece no plano; fontes do
próximo capítulo ou do planejamento global inválidas.

**Avisa** (segue, mas cada aviso é prosa que falta): manuscrito do
capítulo já existe (será sobrescrito ao aceitar); capítulo anterior sem
manuscrito ou sem entrada em `continuidade.json`; `[TODO` esquecido na
VOZ ou no CANON; voz com menos de dois trechos de exemplo; plano mais
batidas com menos da metade do mínimo da faixa; referência por linhas que
pode ter mudado; batidas declaradas que não existem.

O exemplo em [`../exemplos/livro-minimo/`](../exemplos/livro-minimo/)
passa nessa conferência sem nenhum bloqueio.
