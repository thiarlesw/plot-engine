import { existsSync, readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import {
  CLI_TIMEOUT_PADRAO_MS,
  CLI_TIMEOUT_REVISAO_DE_ATO_MS,
  PAPEIS,
} from '../src/livro/chamada'
import { extrairSecao } from '../src/livro/livro'
import { instrucoesAuditor } from '../src/papeis/auditor'
import { instrucoesAuditorVoz } from '../src/papeis/auditor-voz'
import { instrucoesEscritor } from '../src/papeis/escritor'
import { instrucoesIntimidade } from '../src/papeis/intimidade'
import { instrucoesRevisor } from '../src/papeis/revisor'
import { instrucoesRegistrador } from '../src/papeis/registrador'
import { instrucoesRevisorDeAto } from '../src/papeis/revisor-de-ato'

// Só as decisões explícitas do autor sobre o porte do Bun mudam os rascunhos mantidos aqui.
const ALTERACOES = {
  auditor: [
    [
      'Não invente agendamento ou citação. Arrays ficam vazios quando não houver item demonstrável.',
      'Não invente agendamento ou citação. Use `continuity.revelacoes` para registrar quem fica sabendo, neste capítulo, de um fato já registrado: `factId` do fato, `quem` (lista de pessoas) e `quote` do candidato em que a pessoa fica sabendo. Quem viveu a cena de origem já sabe e não entra. O fato precisa estar ativo; fato novo do próprio capítulo também pode ser revelado a alguém nele. Arrays ficam vazios quando não houver item demonstrável.',
    ],
    // Decisão do autor em 06/12/2026 (qualidade): o auditor testa se cada virada tem causa que obriga o personagem.
    [
      'o que cada personagem sabe naquele instante e se a cena faz o trabalho dramático do plano. Um fio',
      'o que cada personagem sabe naquele instante e se a cena faz o trabalho dramático do plano. Teste cada virada e cada decisão como leitor desconfiado: a causa está na página e obriga o personagem, ou o próprio texto oferece uma saída que ele não toma e não explica (por exemplo, uma alternativa dita em cena e depois esquecida)? Virada contornável pelo que o texto oferece é falha de plano, `required`. Um fio',
    ],
    // Decisão do autor em 07/12/2026 (reauditoria confere): o required novo nasce só nas linhas alteradas; o achado novo
    [
      '**Regressões.** Identificar eventuais regressões introduzidas pelo patch:\n\n- Usar `basis: "regression"`, citando a passagem da base pré-patch em `comparison` e justificando o nexo causal.\n- Regressões não estão limitadas aos parágrafos editados se o patch criou contradição com o resto do capítulo.\n- Não reabrir apontamentos de mero gosto sobre texto que não foi tocado.',
      '**Regressões e releitura integral na reauditoria.** Em toda reauditoria, releia o candidato inteiro do começo ao fim (não apenas os trechos alterados). Verifique continuidade, fatos, cronologia, objetos, voz e plano no capítulo todo:\n\n- Usar `basis: "regression"`, citando a passagem da base pré-patch em `comparison` e justificando o nexo causal.\n- Regressões não estão limitadas aos parágrafos editados se o patch criou contradição com o resto do capítulo.\n- A reauditoria confere, não recomeça: verifique se cada `required` anterior foi resolvido e se a revisão quebrou algo nas linhas alteradas, inclusive VOZ e base formal. Infração da VOZ introduzida pela revisão é `regression` e `required`.\n- Problema novo fora dos trechos alterados, mesmo de continuidade, cânone, plano ou VOZ, vai como `optional` (`basis: "critical_existing"`, com o critério explícito em `evidence.criterion`): entra nos opcionais em aberto do relatório e não reabre o ciclo. Só o impasse estrutural (`authority_conflict` ou `scope`) continua `required`, com `blocked`.\n- Não reabrir apontamentos de mero gosto sobre texto que não foi tocado.',
    ],
    [
      'Cada fato usa `statement` e `quote`; cada fio, `description` e `evidence`.',
      'Cada fato usa `statement` e `quote`; cada fio, `description` e `evidence`. Cada fato pode levar também, opcionais, `kind` e `motivo`: com eles, o motor monta para o escritor as páginas de quem sabe o quê, do repertório, dos acordos e do tempo, sem outra leitura do capítulo. `kind` diz a natureza do fato: `mundo`, `personagem`, `saber` (quem sabe ou esconde o quê), `promessa`, `fala`, `gesto`, `imagem`, `objeto`, `tempo` (dia, hora, ordem dos acontecimentos) ou `sentimento`. Na dúvida entre dois, escolha o que o escritor mais precisaria achar depois. `motivo` é o nome curto, em minúsculas, de um gesto, imagem ou objeto que pode voltar: `aliança girada`, `caneca lascada`. Repita o mesmo nome toda vez que o motivo voltar, porque é por ele que o motor conta as voltas.',
    ],
    [
      'Escreva a continuidade no idioma do capítulo, apenas o delta estabelecido no candidato. Use os IDs dos fatos e fios que mudaram; omita os que ficaram como estavam.',
      'Escreva a continuidade no idioma do capítulo: o delta que o candidato inteiro estabelece contra a continuidade aceita dos capítulos anteriores. Na reauditoria vale o mesmo: a continuidade do texto final substitui a da auditoria anterior, e não se limita ao que a revisão mudou. Use os IDs dos fatos e fios que mudaram em relação à continuidade aceita; omita os que ficaram como estavam nela.',
    ],
    [
      'a infração comprovada por citação é apontamento, e não conta como traço deliberado da voz.',
      'a infração comprovada por citação é apontamento `required`, e não conta como traço deliberado da voz. Problema de craft sem regra expressa (ritmo, fluidez, escolha vocabular) é `optional`. Havendo regra expressa vinculante da VOZ, do CANON, das regras do livro ou da base do estúdio, a infração demonstrada é `required`: não a rebaixe a `optional` por parecer pequena, porque o texto aceito fica com ela.',
    ],
    ["  \"findings\": [\n    {\"id\":\"...\", \"severity\":\"required\"|\"optional\", \"basis\":\"initial\", \"evidence\":{\"kind\":\"candidate\",\"quote\":\"...\"}, \"issue\":\"...\", \"instruction\":\"...\"}\n  ],\n  \"resolutions\": [{\"findingId\":\"...\", \"status\":\"resolved\"|\"unresolved\"}],\n  \"sceneCoverage\": [{\"id\":\"...\", \"covered\":true}],\n  \"continuity\": {\n    \"summary\":\"...\",\n    \"facts\":[{\"id\":\"...\",\"statement\":\"...\",\"status\":\"active\"|\"superseded\",\"quote\":\"...\"}],\n    \"openThreads\":[{\"id\":\"...\",\"description\":\"...\",\"status\":\"open\"|\"advanced\"|\"closed\",\"evidence\":\"...\"}]\n  }\n}", "  \"findings\": [\n    {\"id\":\"...\", \"severity\":\"required\"|\"optional\", \"basis\":\"initial\", \"evidence\":{\"kind\":\"candidate\",\"quote\":\"...\"}, \"issue\":\"...\", \"instruction\":\"...\"}\n  ],\n  \"resolutions\": [{\"findingId\":\"...\", \"status\":\"resolved\"|\"unresolved\"}],\n  \"sceneCoverage\": [{\"id\":\"...\", \"covered\":true}],\n  \"changedSpanChecks\": [{\"spanId\":\"T001\", \"status\":\"ok\"|\"finding\", \"findingId\":\"... (só com finding)\"}],\n  \"continuity\": {\n    \"summary\":\"...\",\n    \"facts\":[{\"id\":\"...\",\"statement\":\"...\",\"status\":\"active\"|\"superseded\",\"quote\":\"...\",\"kind\":\"mundo\"|\"personagem\"|\"saber\"|\"promessa\"|\"fala\"|\"gesto\"|\"imagem\"|\"objeto\"|\"tempo\"|\"sentimento\",\"motivo\":\"...\"}],\n    \"openThreads\":[{\"id\":\"...\",\"description\":\"...\",\"status\":\"open\"|\"advanced\"|\"closed\",\"evidence\":\"...\"}],\n    \"commitments\":[{\"id\":\"A-<capítulo>-<n>\",\"quem\":\"...\",\"oque\":\"...\",\"quando\":\"...\",\"onde\":\"...\",\"quote\":\"...\",\"status\":\"open\"|\"kept\"|\"moved\"|\"broken\"}],\n    \"revelacoes\":[{\"factId\":\"...\",\"quem\":[\"...\"],\"quote\":\"...\"}]\n  }\n}\n\n`changedSpanChecks` só existe na reauditoria, um por trecho alterado listado no pedido; na primeira auditoria, omita. `kind` e `motivo` são opcionais em cada fato; `commitments` e `revelacoes` só quando houver item demonstrável."],
    // Melhoria de qualidade/eficiência (07/12/2026): evitar sugestão auto-contraditória e varrer tudo na 1ª passada.
    ['Dê instrução causal e localizada em português; não reescreva a prosa.', 'Dê instrução causal e localizada em português; não reescreva a prosa. Ao sugerir alternativa ou exemplo em `instruction`, confira antes os parágrafos vizinhos e as regras expressas da VOZ para não sugerir palavra, imagem ou construção que crie repetição ou regressão.'],
    ['Na primeira auditoria, use `basis: "initial"` e `resolutions: []`.', 'Na primeira auditoria, varra de uma só vez todas as infrações expressas de VOZ, continuidade, cronologia, objetos, pronomes e contagem de figuras, sem deixar erros evidentes para a reauditoria; use `basis: "initial"` e `resolutions: []`.'],
    // PLANO-PROSA-VIVA Etapa 1 (09/12/2026): falha de plano vale só para o que o plano fixa, nunca para exemplo, lista ou proporção.
    [
      'documentos ficcionais em citação Markdown.\n\nRepetições expressivas intencionais',
      'documentos ficcionais em citação Markdown.\n\nFalha de plano vale só para o que o plano fixa: o que acontece, a causa, quem sabe o quê e o estado no fim da cena ou do capítulo. Exemplo entre parênteses, lista de objetos ou de detalhes ilustrativos e proporção entre cenas são possibilidades para o escritor usar como a cena pedir; a ausência deles não é falha de plano nem apontamento `required`, porque cobrá-los de volta manda transcrever o plano em vez de escrever a cena.\n\nRepetições expressivas intencionais',
    ],
  ],
  revisor: [
    ['Não omita um ID se a correção não couber no limite de tamanho, não tiver âncora confiável ou romper o plano ou o cânone.', 'Não omita um ID se a correção não couber numa edição local, não tiver âncora confiável ou romper o plano ou o cânone.'],
    ['Confira o saldo de palavras somando o que cada edição tira e acrescenta. Respeite os limites calculados no pedido: a revisão não pode mudar a extensão em mais de 10% nem ficar abaixo do mínimo. Não desenvolva material para preencher faixa; use somente correções locais justificadas e registre um blocker quando o problema exigir reescrita.', 'O pedido traz a contagem de palavras do motor e o mínimo do capítulo. A extensão não é motivo de correção: quando o pedido disser que o resultado não pode ficar abaixo do mínimo, confira o saldo somando o que cada edição tira e acrescenta. Não desenvolva material para preencher faixa; use somente correções locais justificadas e registre um blocker quando o problema exigir reescrita.'],
    // Decisão do autor em 07/12/2026 (caso de um livro de ensaio): a nota coberta pelas edições se declara com notaCoberta, não com blocker AUTOR.
    ['Use `AUTOR` só para o que a nota solicitou sem achado correspondente. Sem achados nem nota', 'Use `AUTOR` só para o que a nota solicitou sem achado correspondente. Se a nota não pede nada além do que as edições dos achados já fazem, não devolva blocker `AUTOR`: acrescente `"notaCoberta": true` ao JSON. Sem achados nem nota'],
    ['Antes de entregar, releia cada trecho que mudou, filtro por filtro.', 'Antes de entregar, releia cada trecho que mudou, filtro por filtro.\n\nQuando a única correção possível exigir violar uma proibição da VOZ, devolva um blocker no formato `ID: a correção exigiria violar a VOZ (<regra>)` em vez de editar.'],
    // Melhoria de qualidade/eficiência (07/12/2026): checar vizinhos contra repetição e não copiar cegamente a sugestão do auditor.
    [
      'Após cada alteração, confira o parágrafo anterior, o alterado e o posterior; se os pontos forem interdependentes, releia o capítulo inteiro.',
      'Após cada alteração, confira os dois parágrafos anteriores, o alterado e os dois posteriores contra repetição lexical ou de imagem (regra 9 da VOZ), estado de objetos e cronologia; nunca adote cegamente uma frase ou imagem sugerida na `instruction` do auditor sem verificar se ela não repete os parágrafos vizinhos nem viola a VOZ; se os pontos forem interdependentes, releia o capítulo inteiro.',
    ],
    // Plano voz do narrador (M6, 08/12/2026): leitura por REGIME / COTA / muros e meio em vez de "pares ERRADO/CERTO".
    [
      'A VOZ é escrita como restrição: filtros, proibições e pares ERRADO/CERTO.',
      'Leia a VOZ pelo que marca como REGIME (vale em toda frase, narração incluída), COTA (teto, nunca meta), proibições e pelos muros e meio do guia (entre o robô e o melodrama), sem nunca levar formulação do guia, da ficha ou do plano para a prosa.',
    ],
  ],
  intimidade: [
    [
      "Compare cada passagem com a função narrativa prevista. Preserve o que já funciona. Desenvolva apenas insuficiências reais: elipse não autorizada, metáfora que esconde corpos, descrição mecânica, salto físico ou perda da voz. Lacuna de detalhe é decisão pela VOZ e pela régua do livro, não bloqueio. Bloqueio existe apenas quando o plano contradiz o cânone ou não prevê a cena necessária.\n\nA cena deve transformar relação, caráter ou conflito. Construa o limiar com decisão e hesitação; a construção com avanço, recuo e consentimento legível; a imersão em cena aberta, sensação física e pensamento breve; o ápice com resposta corporal e carga emocional do POV; e a reverberação com corpos, respiração, cuidado ou silêncio que fixe o estado de saída. Ajuste o peso das fases à situação, sem fórmula metronômica.\n\nMantenha primeira pessoa e filtro do narrador: alterne sensação interna com leitura externa do parceiro por sinais observáveis, sem onisciência nem descrição do próprio corpo como se fosse câmera externa. Mostre quem inicia, conduz e se entrega, preservando agência de quem recebe e vulnerabilidade de quem conduz. Faça blocking visível: mãos, ombros, quadris, pernas, apoios, peso e mudanças de posição têm causa. Use tato, temperatura, cheiro, som e gosto em detalhes específicos; evite clichê, anatomia floreada, registro de prontuário, eufemismo arcaico e jura caricata. O léxico deve caber na boca e na cabeça daquele personagem; varie sem inventar sinônimos.\n\nLeia os parágrafos vizinhos antes de fechar cada trecho para casar tempo, luz, posição, clima e repetição. Preserve falas-chave, marcos de continuidade e passagens não íntimas. Siga a convenção de diálogo e a pontuação do estúdio: sem ponto e vírgula, sem travessão intercalado na narração, dois-pontos só entre dígitos ou em documentos ficcionais em citação Markdown. Fora das cenas indicadas, o capítulo fica intocado.",
      "A VOZ, o plano de intimidade e as decisões do autor governam o registro no idioma do livro.\n\nSem moralismo, sem eufemismo arcaico e sem resumo sentimental no fim.\n\n## 1. Antes de escrever: o que a cena precisa\n\nLeia a cena íntima do rascunho contra o plano e decida, passagem por passagem:\n\n1. **Insuficiente:** o plano pede cena explícita e o rascunho suavizou, resumiu, desviou a câmera sem autorização, escondeu os corpos em metáfora ou descreveu o ato de forma mecânica, descolada do que um corpo sente. Abra e desenvolva.\n2. **Já funciona:** a passagem entrega a concretude física e emocional pedida, ou a contenção ali é do plano. Não mexa.\n3. **Lacuna de régua:** o plano não fixa um detalhe (um verbo, um termo, um gesto). Decida pela voz do POV e pela régua do livro. Isso não bloqueia a etapa.\n\nBloqueio é só o que nenhuma escolha de prosa resolve: o plano manda contradizer o cânone ou falta a cena inteira no plano.\n\n## 2. Função narrativa\n\nToda cena íntima faz trabalho: revela caráter, transforma a relação, resolve ou escala um conflito, vira um ponto da história ou ressignifica uma ferida. Saiba qual é antes de escrever e chegue ao estado de saída que o plano prevê. Sexo que não muda nada entre os dois vira passagem descartável.\n\n## 3. Arquitetura em cinco fases\n\nO peso de cada fase depende do tipo de cena: primeira vez e descoberta pesam o limiar; urgência o comprime.\n\n- **Limiar:** o momento antes de cruzar. Decisão visível, hesitação honesta, permissão que carrega o contexto (\"por que agora?\").\n- **Construção:** escalada não linear, com avanço e recuo (tocar, pausar, esperar resposta). Consentimento verificado como combustível de tensão. Quando o ato pede, a preparação física acontece em cena (dedos, lubrificação, paciência, respiração tentando relaxar). Não salte do beijo para a penetração.\n- **Imersão:** o ato vivido por dentro, em cena aberta, sensação física intercalada com pensamento breve do POV e o parceiro presente. Sem elipse não autorizada e sem relatório de movimentos.\n- **Ápice:** a sensação física (orgasmo, espasmo, fôlego perdido) junto com a carga emocional daquele personagem: alívio, defesa que cai, o nome do outro na garganta, a perda de controle que é só dele.\n- **Reverberação:** não corte no segundo do orgasmo. Corpos encaixados, respiração baixando, um gesto pequeno de cuidado, silêncio que significa, uma frase de guarda baixa. É aqui que o estado de saída se fixa.\n\n## 4. Câmera em primeira pessoa e voz\n\n- Alterne **câmera interna** (o que o narrador sente no próprio corpo: calor na espinha, respiração travando, umidade, dureza, pressão, ardência, preenchimento, latejar, arrepio) e **câmera externa interpretada** (o prazer do parceiro lido nos sinais: mãos tremendo, dedos no quadril, som preso na garganta, olhar, ritmo que muda).\n- Erros: câmera travada (só a própria sensação, e o parceiro some; ou só observação fria); onisciência acidental (afirmar o que o outro pensa sem sinal no corpo); auto-objetificação (o narrador descrevendo o próprio corpo de fora).\n- **Teste de reconhecimento:** o POV continua soando como ele mesmo no pico da cena, com o filtro de atenção, a ironia, a ansiedade ou a tentativa de controle de sempre. A passagem íntima nunca soa como enxerto de um narrador erótico genérico.\n\n## 5. Dinâmica de poder\n\n- Separe **quem inicia**, **quem conduz** o ritmo e **quem se entrega**, e mostre isso em ação física e fala curta, marcando as viradas quando houver.\n- Quem recebe também tem agência: pede, puxa, guia, provoca. Quem conduz também mostra urgência, vulnerabilidade ou cuidado ao ler o corpo do outro.\n- A dinâmica carrega o subtexto da relação: o toque diz o que a boca hesita em admitir.\n\n## 6. Ritmo, sentidos e concretude\n\n- Frase de respiração ampla na antecipação e na reverberação; frase direta, curta e quebrada na perda de controle. Sem padrão metronômico e sem cota de palavras.\n- Além da visão e do tato: **olfato** (pele aquecida, suor, cabelo, lençol), **audição** (respiração que falha, pele contra pele, voz rouca, pausa tensa) e **paladar**.\n- Blocking: posição de ombros, quadris, mãos e pernas, o peso do corpo, os pontos de apoio (mesa, chão, colchão, parede). Corpo não muda de posição sem apoio visível.\n- Fora: metáfora abstrata que troca a sensação específica por um clichê intercambiável.\n\n## 7. Léxico no idioma do capítulo\n\n**Teste de registro:** a palavra cabe na boca e na cabeça daquele personagem, e o registro fica estável do começo ao fim da cena. Use a VOZ e o glossário do livro.\n\n**Variação sem sinônimo inventado:** não repita o mesmo termo em série, mas não floreie para variar. Alterne entre termo direto, pronome claro no contexto, parte específica e reação física.\n\n**Não use:** tom de prontuário, anatomia floreada, exclamação caricata, jura em loop, autoelogio de tamanho ou sintaxe calcada em outro idioma.\n\n## 8. Costura e escopo\n\n- Trabalhe só nas passagens íntimas que o plano pede. Fora delas, o rascunho fica como está.\n- Antes de fechar cada trecho, releia o parágrafo de cima e o de baixo: tempo verbal, posição dos corpos, luz, clima emocional e repetição de palavra precisam casar.\n- Preserve falas-chave, marcos de continuidade e dinâmicas já estabelecidas no capítulo.\n- Siga a convenção de diálogo e a pontuação do estúdio: sem ponto e vírgula, sem travessão intercalado na narração, dois-pontos só entre dígitos ou em documentos ficcionais em citação Markdown.",
    ],
    // Decisão do autor em 06/12/2026: auditoria contra o Bun, achado 8 (o texto-base é o "Rascunho integral" do pedido, livro/pedidos.ts).
    ["Leia VOZ, CANON, plano, dossiê e texto-base no idioma do livro.", "Leia VOZ, CANON, plano, dossiê e o rascunho integral no idioma do livro."],
  ],
  'revisor-de-ato': [
    [
      "Não promova gosto a erro.",
      "Não promova gosto a erro.\n\n## As duas lentes\n\nAvalie o material sob duas lentes interdependentes e de igual peso:\n\n### Lente A: Realização e Coerência Dramática\n- **Causalidade e Consequência:** as escolhas, ações e recuos dos personagens geram atrito palpável e consequências no mundo narrativo, ou eventos se sucedem sem atrito real?\n- **Progressão do Vínculo e Dinâmica Relacional:** as relações humanas ou românticas se transformam de modo crível e sentido, com oscilação real de proximidade, tensão e subtexto, ou saltam degraus emocionais sem dramatização?\n- **Espinha Estrutural e Ritmo do Conjunto:** a dosagem de tempo narrativo, alternância de pesos cênicos e peso relativo dos episódios sustentam a tensão e a urgência da leitura?\n- **Complexidade e agência de personagens:** motivações íntimas, contradições e resistências mudam o que os personagens escolhem, ou eles agem como peões da trama? Nomear um sentimento pode esclarecer a escolha; critique a explicação que só repete a cena ou toma o lugar de uma ação necessária.\n- **Forma do Enredo:** o livro cai nos padrões que o modelo repete quando ninguém vigia? Cenas que sobem sempre no mesmo degrau, sem pico nem virada brusca. Conflito resolvido pela aceitação interior do protagonista em vez de ato, escolha com custo ou interferência de outro. Tema explicado em diálogo ou no fecho. Dilema moral que já chega com a resposta certa. Um caso isolado é escolha; o padrão repetido em vários capítulos é achado, com âncora literal de cada ocorrência.\n\n### Lente B: Potência Criativa Emergente\n- **Profundidade Psicológica e Subtexto:** diálogos e interações carregam segundas intenções, não ditos e atrito subcutâneo, ou tudo é articulado de forma didática e conveniente na superfície?\n- **Imaginação na Execução Cênica:** as cenas escapam de automatismos e lugares-comuns do gênero, ancorando-se em detalhes específicos, sensoriais e inesperados?\n- **Oportunidades Desperdiçadas na Prosa:** ganchos emocionais, ironias situacionais ou atritos que brotaram organicamente no texto, mas que o autor/narrador abandonou sem explorar o impacto dramático prometido. Um fio marcado como `Ponta solta` no LEDGER é decisão do autor, não oportunidade desperdiçada.\n\n## Dimensões de avaliação\n\nA avaliação estruturada cobre sete dimensões formais:\n1. `creative_quality`: vitalidade imaginativa, especificidade e densidade das soluções cênicas.\n2. `emergent_potential`: tensões latentes, possibilidades dramáticas abertas e potência não desenvolvida.\n3. `structure`: ritmo macro, causalidade, proporção cênica e arquitetura dos arcos.\n4. `character`: complexidade psicológica, consistência, motivação interna e agência.\n5. `relationship`: subtexto, progressão relacional, proxêmica, vulnerabilidade e dinâmicas de poder.\n6. `voice`: solidez e integridade dos pontos de vista (POV) e registro emocional.\n7. `texture`: detalhamento sensorial, respiração da prosa e peso físico dos ambientes.\n\nPara cada dimensão avaliada:\n- julgamento: `realized` (plenamente realizada e sustentada), `underdeveloped` (subdesenvolvida, insuficiente ou carente de intervenção) ou `not_applicable` (não aplicável ao recorte específico).\n- justificativa analítica fundamentada, não vazia.\n- citações literais que demonstram o julgamento, cada uma numa linha `**Trecho:**`.\n- As sete dimensões DEVEM ser avaliadas explicitamente. `voice` e `texture` nunca admitem `not_applicable`; nas demais dimensões, a inaplicabilidade exige justificativa fundamentada no recorte.",
    ],
    [
      "2. `## Macro`: um subtítulo `###` por tema, nos temas acima que tiverem o que dizer.",
      "2. `## Macro`: um subtítulo `###` por tema, nos temas acima que tiverem o que dizer. Logo depois, `## Dimensões`: um subtítulo `###` por dimensão, com o nome dela (`creative_quality` e as outras, na ordem acima), seguido do julgamento, da justificativa e das linhas `**Trecho:** \"...\"` que o sustentam.",
    ],
    // Decisão do autor em 09/12/2026: o papel passa a rodar em Opus pelo claude (cota do agy esgotada); o idioma vem do pedido; a carta ao escritor fecha o parecer.
    [
      "Você é um leitor crítico de outra família de modelo, chamado para achar o que o modelo que escreveu o livro não enxerga em si mesmo. Os capítulos foram escritos e auditados por Claude. Você revisa",
      "Você é um leitor crítico, chamado para achar o que quem escreveu o livro não enxerga em si mesmo: cada capítulo foi escrito e auditado isolado, e só você lê o conjunto, em sequência. Você revisa",
    ],
    [
      "5. `## O que funciona e deve ser preservado`.",
      "5. `## O que funciona e deve ser preservado`.\n6. `## Carta ao escritor`: sempre a última seção. Não é para o autor: é para quem vai escrever os próximos capítulos, e o motor a põe no dossiê dele. Até 400 palavras, em prosa, com três partes:\n   - o que está vivo no livro e o escritor deve manter;\n   - o que o leitor já viu demais, lendo em sequência: moldes de frase, gestos, bordões de personagem, jeitos de abrir e de fechar capítulo, dizendo quantas vezes e em quais capítulos;\n   - o que a voz prometeu e não aparece.\n   Regras da carta: descreva o molde em vez de citar frase pronta; NUNCA dê palavra ou expressão para o escritor usar, porque a palavra dada vira o bordão seguinte; nada de proibição em lista, diga o que o leitor sente ao reencontrar aquilo. A carta não tem linhas `**Trecho:**` e o motor não a confere contra os capítulos.",
    ],
    // Decisão do autor em 10/12/2026 (beta do Livro de ensaio): o traço pedido na carta virou molde no ato seguinte; a carta
    // confere e leva adiante a do ato anterior.
    [
      "   - o que a voz prometeu e não aparece.\n",
      "   - o que a voz prometeu e não aparece: diga que o traço cabe onde a cena o pedir, e não em todo capítulo, porque o escritor que lê \"falta X\" põe X em cada capítulo seguinte e o traço vira o molde da próxima carta.\n",
    ],
    [
      "diga o que o leitor sente ao reencontrar aquilo. A carta não tem",
      "diga o que o leitor sente ao reencontrar aquilo. Se o pedido trouxer a carta do ato anterior, ela já foi lida pelo escritor: confira nos capítulos deste ato o que ela pediu. O molde que ela nomeou e que sumiu não volta à carta; o que ela nomeou e voltou, diga que voltou; o traço que ela pediu e que agora se repete em capítulo após capítulo, nomeie como molde novo. A carta nova substitui a anterior no dossiê do escritor, então leve adiante, em uma frase, o que da anterior ainda vale. A carta não tem",
    ],
    [
      "Escreva em português do Brasil, direto,",
      "Escreva o texto do parecer no idioma do livro, que o pedido informa; os títulos das seções, os rótulos dos achados e os valores de gravidade ficam como acima, porque o motor os lê. Seja direto,",
    ],
  ],
  // Papel novo (registrador da memória, 07/12/2026): sem alteração sobre o original guardado em papeis-originais/.
  registrador: [],
} satisfies Record<string, Array<[string, string]>>

const instrucoesPapeis = {
  auditor: instrucoesAuditor,
  revisor: instrucoesRevisor,
  intimidade: instrucoesIntimidade,
  'revisor-de-ato': instrucoesRevisorDeAto,
  registrador: instrucoesRegistrador,
}

// O texto anterior de cada papel, quando guardado no repositório (`papeis-originais/`), é a referência que o teste
// abaixo compara com as instruções atuais. Papel sem arquivo original aqui tem o caso pulado (`skipIf`).
const origemDoPapel = (papel: keyof typeof instrucoesPapeis) => new URL(`./papeis-originais/${papel}.md`, import.meta.url)

describe('papéis literários', () => {
  it('todos os papéis estão registrados em PAPEIS com modelos e limites exatos', () => {
    // revisor-leve (Opus medium) e revisor-forte (Opus high) compartilham instrucoesRevisor (livro/correcao-pequena.ts).
    expect(Object.keys(PAPEIS).sort()).toEqual([
      'auditor',
      'auditor-factual',
      'auditor-factual-fallback',
      'auditor-voz',
      'escritor',
      'intimidade',
      'registrador',
      'revisor',
      'revisor-de-ato',
      'revisor-forte',
      'revisor-leve',
      'segundo-leitor-de-ato',
    ])
    expect(PAPEIS['auditor-factual'].modelo).toMatchObject({ provider: 'plot/claude', modelId: 'claude/sonnet-medium' })
    expect(PAPEIS['auditor-factual-fallback'].modelo).toMatchObject({ provider: 'plot/claude', modelId: 'claude/sonnet-medium' })
    expect(PAPEIS['auditor-voz'].modelo).toMatchObject({ provider: 'plot/claude', modelId: 'claude/opus-medium' })
    expect(PAPEIS.registrador.modelo).toMatchObject({ provider: 'plot/claude', modelId: 'claude/sonnet-medium' })
    expect(PAPEIS.registrador.timeoutMs).toBe(CLI_TIMEOUT_PADRAO_MS)
    expect(PAPEIS.registrador.instrucoes).toBe(instrucoesRegistrador)
    expect(PAPEIS.escritor.modelo).toMatchObject({ provider: 'plot/claude', modelId: 'claude/opus-high' })
    expect(PAPEIS.auditor.modelo).toMatchObject({ provider: 'plot/claude', modelId: 'claude/sonnet-medium' }) // releitura da revisão de ato; teste do autor por cota, 10/12/2026
    expect(PAPEIS.revisor.modelo).toMatchObject({ provider: 'plot/claude', modelId: 'claude/opus-medium' })
    expect(PAPEIS['revisor-leve'].modelo).toMatchObject({ provider: 'plot/claude', modelId: 'claude/opus-medium' })
    expect(PAPEIS['revisor-forte'].modelo).toMatchObject({ provider: 'plot/claude', modelId: 'claude/opus-high' })
    expect(PAPEIS['revisor-forte'].instrucoes).toBe(instrucoesRevisor)
    expect(PAPEIS['revisor-forte'].timeoutMs).toBe(CLI_TIMEOUT_PADRAO_MS)
    expect(PAPEIS.intimidade.modelo).toMatchObject({ provider: 'plot/claude', modelId: 'claude/opus-medium' })
    expect(PAPEIS['revisor-de-ato'].modelo).toMatchObject({ provider: 'plot/claude', modelId: 'claude/opus-high' })
    // Segundo leitor (10/12/2026): o agy lê com as mesmas instruções do revisor de ato, sem alteração, e com o mesmo prazo.
    expect(PAPEIS['segundo-leitor-de-ato'].modelo).toMatchObject({ provider: 'plot/agy', modelId: 'agy/gemini-4-neon-high' })
    expect(PAPEIS['segundo-leitor-de-ato'].instrucoes).toBe(instrucoesRevisorDeAto)
    expect(PAPEIS['segundo-leitor-de-ato'].timeoutMs).toBe(CLI_TIMEOUT_REVISAO_DE_ATO_MS)
    expect(PAPEIS.escritor.timeoutMs).toBe(CLI_TIMEOUT_PADRAO_MS)
    expect(PAPEIS.auditor.timeoutMs).toBe(CLI_TIMEOUT_PADRAO_MS)
    expect(PAPEIS.revisor.timeoutMs).toBe(CLI_TIMEOUT_PADRAO_MS)
    expect(PAPEIS.intimidade.timeoutMs).toBe(CLI_TIMEOUT_PADRAO_MS)
    expect(PAPEIS['revisor-de-ato'].timeoutMs).toBe(CLI_TIMEOUT_REVISAO_DE_ATO_MS)
    expect(CLI_TIMEOUT_PADRAO_MS).toBe(20 * 60 * 1000)
    expect(CLI_TIMEOUT_REVISAO_DE_ATO_MS).toBe(45 * 60 * 1000)
    expect(PAPEIS.intimidade.instrucoes).toBe(instrucoesIntimidade)
  })

  it('escritor-agente (Passo 1) e afinador de voz respeitam os prompts operacionais', () => {
    expect(instrucoesEscritor).toMatch(/^# Escritor$/m)
    expect(instrucoesEscritor).not.toContain('ar-condicionado')
    expect(instrucoesEscritor).toContain('rascunho.md')
    expect(instrucoesEscritor).toContain('<!-- ecos')
    expect(instrucoesEscritor).toContain('blockers')
    expect(instrucoesEscritor).toContain('## Ofício da cena')
    expect(instrucoesEscritor).toContain('## Forma do enredo na cena')
    expect(instrucoesEscritor).not.toContain('ERRADO/CERTO')
    expect(instrucoesEscritor).not.toContain('escrita pelo avesso')
    expect(instrucoesEscritor).toContain('a VOZ diz como o narrador soa e pensa')
    expect(instrucoesEscritor).not.toContain('terceiro-tempo:')
    expect(instrucoesEscritor).not.toContain('FECHA EM')
    expect(instrucoesEscritor).not.toContain('maçaneta')
    expect(instrucoesEscritor).not.toContain('zumbido')
    expect(instrucoesEscritor).not.toContain('português')
    expect(instrucoesEscritor).toContain('no idioma do livro')
    expect(instrucoesEscritor).toContain('Quando o capítulo pede interação de casal')
    expect(instrucoesAuditorVoz).toMatch(/^# Auditor de voz$/m)
    expect(instrucoesAuditorVoz).toContain('Leave slack')
    expect(instrucoesAuditorVoz).toContain('no máximo 6 achados `required`')
    expect(instrucoesAuditorVoz).toContain('Recitação de ficha, guia ou plano')
    expect(instrucoesAuditorVoz).toContain('comenta o próprio registro ou jeito de falar')
    expect(instrucoesAuditorVoz).toContain('explica a própria piada')
    expect(instrucoesAuditorVoz).not.toContain('eu anoto tudo')
    expect(instrucoesAuditorVoz).not.toContain('montando teoria')
    expect(instrucoesAuditorVoz).toContain('Deriva de registro')
    expect(instrucoesAuditorVoz).toContain('Traço da ficha repetido como tique ou piada')
    expect(instrucoesAuditorVoz).toContain('"recitacao"')
    expect(instrucoesAuditorVoz).toContain('"deriva_registro"')
    expect(instrucoesAuditorVoz).toContain('"tique_ficha"')
    for (const ruido of ['ar-condicionado', 'zumbido', 'bipe', 'ronco', 'tique-taque']) {
      expect(instrucoesAuditorVoz).not.toContain(ruido)
    }
    expect(instrucoesRevisor).not.toContain('ERRADO/CERTO')
    expect(instrucoesRevisor).toContain('REGIME')
    expect(instrucoesRevisor).toContain('COTA')
    expect(instrucoesRevisor).toContain('muros e meio')
  })

  for (const papel of Object.keys(instrucoesPapeis) as Array<keyof typeof instrucoesPapeis>) {
    const origem = origemDoPapel(papel)
    it.skipIf(!existsSync(origem))(`o papel ${papel} preserva o rascunho inteiro, só com as mudanças autorizadas`, () => {
      let esperado = readFileSync(origem, 'utf-8')
        .replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n/, '')
        .replace(/^<!--[\s\S]*?-->\r?\n/gm, '')
        .trim()
      for (const [antes, depois] of ALTERACOES[papel]) {
        expect(esperado.split(antes)).toHaveLength(2) // a âncora existe no original, uma vez
        esperado = esperado.replace(antes, () => depois)
      }
      expect(PAPEIS[papel].instrucoes).toBe(esperado)
      expect(instrucoesPapeis[papel]).toBe(esperado)
    })
  }
})

describe('revisor de ato', () => {
  it('as instruções pedem leitura linha a linha, os dois níveis e o formato do parecer, e dizem que ele só lê', () => {
    expect(instrucoesRevisorDeAto).toMatch(/^# Revisor de ato$/m)
    for (const trecho of [
      'linha a linha',
      'Macro',
      'Micro',
      '## Veredito',
      '## Repetições entre capítulos',
      '## O que funciona',
      '**Trecho:**',
      'erro',
      'risco',
      'gosto',
      'permissão de leitura',
      'Não amostre',
    ]) {
      expect(instrucoesRevisorDeAto).toContain(trecho)
    }
  })
})

describe('extrairSecao', () => {
  const texto = '# T\n\n## A\n\n### Cap 1\n\num\n\n#### Sub\n\nsub\n\n### Cap 2\n\ndois\n\n## B\n\nfora\n'
  it('vai do título até o próximo de mesmo nível ou acima, levando os níveis abaixo', () => {
    expect(extrairSecao(texto, '### Cap 1')).toBe('### Cap 1\n\num\n\n#### Sub\n\nsub')
    expect(extrairSecao(texto, '### Cap 2')).toBe('### Cap 2\n\ndois')
  })
  it('falha se a seção não existe', () => {
    expect(() => extrairSecao(texto, '### Cap 9')).toThrow(/Seção não encontrada/)
  })
})
