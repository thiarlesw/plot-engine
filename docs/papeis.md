# Papéis

Cada papel é uma chamada à CLI com instruções próprias em `src/papeis/`,
modelo e esforço fixos no código (`src/livro/chamada.ts`, mapa `PAPEIS`) —
o livro não escolhe modelo. Resposta estruturada volta em JSON validado;
texto livre (capítulo, carta) é conferido por regras do motor antes de
valer.

| Papel | CLI / modelo | Tempo | Escopo |
|---|---|---|---|
| `escritor` | `claude` opus alto | 20 min | Escrever o capítulo |
| `intimidade` | `claude` opus médio | 20 min | Só as cenas íntimas do plano |
| `auditor-factual` | `claude` sonnet médio | 20 min | Fato, plano, cânone, POV |
| `auditor-voz` | `claude` opus médio | 20 min | Voz, registro, ritmo |
| `revisor` / `revisor-leve` / `revisor-forte` | `claude` opus médio / médio / alto | 20 min | Edições pontuais nos trechos apontados |
| `auditor` | `claude` sonnet médio | 20 min | Releitura pós-correção do ato |
| `revisor-de-ato` | `claude` opus alto | 45 min | Parecer de ato/livro, só leitura |
| `segundo-leitor-de-ato` | `agy` gemini-4-neon-high | 45 min | Mesmo parecer, outra família (bônus) |
| `registrador` | `claude` sonnet médio | 20 min | Delta de continuidade do capítulo aceito |

## Escritor

Roda como **agente cercado**: recebe a pasta do livro como diretório
adicionado, com `settings` gerado pelo motor, e escreve o capítulo num
arquivo da pasta da run (`rascunho.md`), relendo e corrigindo antes de
entregar. O prompt é o mesmo nos dois modos (agente e chamada única: a
diferença é só a ferramenta disponível). Regra central: o plano diz o que
acontece, a VOZ diz como o narrador soa — onde divergirem, vale a VOZ. O
escritor não recebe frontmatter de cálculo nem a faixa de palavras como
meta; recebe o dossiê, lê os capítulos aceitos e devolve a prosa (e, no
modo agente, os ecos que declarar, conferidos pelo motor).

## Intimidade

Chamado só quando o capítulo declara `intimate: true`, depois do
escritor. Trabalha como agente de leitura e edição (`Read, Grep, Glob,
Edit`, **sem Write**), só nas passagens íntimas que o plano indica, partindo
do rascunho integral. Não mexe no resto do capítulo. Se o plano pede cena
explícita e o rascunho suavizou, ele desenvolve; se já funciona ou a
contenção é do plano, ele não toca.

## Auditor factual (especialista A)

Só verdade factual: cumprimento do que o plano fixa (acontecimento, causa,
quem sabe o quê, estado no fim), cânone, cronologia, contas, estado físico
dos objetos e limites de POV. Não julga estilo, voz ou ritmo — isso é do
auditor de voz, e abrir achado de voz aqui é erro de escopo. Achados com
prefixo `F-`, evidência em citação literal do candidato ou do plano.
Extensão (contagem de palavras) não é matéria dele.

## Auditor de voz (especialista B)

Só voz, registro e ritmo: quebra da VOZ declarada, deriva de registro ao
longo do capítulo, recitação de ficha/plano, tique repetido, moldes de
prosa de modelo, fala de personagem fora do registro dele, base formal.
Tem **teto rígido em código** — no máximo 6 achados `required` e 2
`optional` por capítulo (categorias como recitação e deriva de registro
nunca são cortadas pelo teto) — para não lixar a prosa viva com micro-achados.
Problema de craft sem regra expressa da VOZ vale `optional`; infração de
regra expressa vale `required`.

Os dois pareceres são fundidos e validados em código (prefixo, citação
exata, teto de voz, regressões e resolvidos na reauditoria). Na
reauditoria, `required` novo fora dos trechos alterados vira `optional`,
salvo impasse estrutural declarado.

## Revisor, revisor-leve e revisor-forte

O revisor não reescreve o capítulo: recebe os `required` indicados e
devolve edições pontuais em JSON (`antes` literal e único no candidato →
`depois`), mais blockers quando a correção exigiria violar a VOZ. A
triagem do motor escolhe o papel: correção pequena (pontuação, pronome,
troca curta sem tipo nomeado) vai para o `revisor-leve`; o ciclo normal
usa o `revisor`; regressão, achado não resolvido e segunda tentativa usam
o `revisor-forte`. As instruções dos três são as mesmas — o que muda é o
modelo/esforço. Quem confirma se a correção prestou é a reauditoria, não
o revisor.

## Auditor (releitura da revisão de ato)

Papel estreito, usado na aplicação da revisão de ato: relê a correção
aplicada e confere se ela entrou e não quebrou voz, fato nem vizinhança.
É o passo que o motor roda depois de o revisor de ato corrigir um capítulo.

## Revisor de ato e segundo leitor

O revisor de ato lê o ato (ou o livro) inteiro, em sequência, como agente
**só de leitura** na pasta do livro (`Read, Grep, Glob`): arco, ritmo entre
capítulos, promessas do ledger, continuidade contra cânone e
`continuidade.json`, nas dimensões macro e micro. Entrega um parecer em
Markdown com veredito, achados por capítulo com `**Trecho:**` (citações
que o motor confere literalmente contra o texto) e a avaliação das sete
dimensões. Num ato comum, dimensão `underdeveloped` não segura o ato: vai
para o relatório final do autor. No portão do livro inteiro, qualquer
dimensão `underdeveloped` impede a aprovação limpa e espera o autor. Ao final, a seção `## Carta ao escritor` resume o que os próximos
capítulos devem carregar ou evitar — ela entra no dossiê do escritor.

Com `aplicar: true`, o motor corrige os achados de gravidade `erro`
capítulo a capítulo (revisor + releitura do `auditor` acima), com os
parágrafos de outros capítulos que já falam do trecho a corrigir no
dossiê dos dois, para a correção não trocar um fato estabelecido por um
inventado, e roda o
portão de novo, com teto de voltas. Depois do Claude aplicar, o **segundo
leitor** (`agy`, outra família de modelo, só leitura, com as mesmas
instruções e o mesmo pedido) lê o trecho já corrigido: os achados dele
são aplicados numa volta só, sem novo portão (são bônus, não trava), e o
parecer dele é gravado e comitado ao lado do primeiro (`<ato>-segundo-leitor.md`),
com a carta dele juntada à do Claude no dossiê seguinte. Sem cota ou com
qualquer falha do `agy`, o ato conclui só com o Claude — nada para por
isso.

## Registrador

Chamado uma vez por aceite, sobre o texto final. Não julga prosa nem
aponta defeito: devolve o **delta de continuidade** do capítulo (fatos,
fios, compromissos, revelações) contra a continuidade aceita, com citação
literal de cada item. Fato que o cânone não traz entra marcado
`foraDoCanon: true` e é gravado em `fatos-novos.md` para o autor decidir
se promove ao `CANON.md`. Fato que muda um fato aceito supersede o antigo;
o resto do acumulado não é copiado.
