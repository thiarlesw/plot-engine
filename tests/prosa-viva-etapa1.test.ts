import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { avisoAbaixoDoMinimo, tamanhoPedidoAoEscritor } from '../src/inngest/capitulo'
import { separarCamadaZero } from '../src/livro/camada-zero'
import { montarIndiceAgente, settingsEscritorAgente } from '../src/livro/livro'
import { pedidoEscritorAgente, pedidoExpansaoAgente, pedidoReescritaAgente } from '../src/livro/pedidos'
import { contarPalavras } from '../src/livro/revisao'
import { instrucoesAuditor } from '../src/papeis/auditor'
import { instrucoesAuditorFactual } from '../src/papeis/auditor-factual'
import { instrucoesEscritor, instrucoesEscritorUnica } from '../src/papeis/escritor'
import { criarLivro, LIVRO } from './helpers/livro'
import { pastaTemp } from './helpers/tmp'

// PLANO-PROSA-VIVA Passo 1 (09/12/2026): escritor-agente cercado, dossiê em duas camadas, sem frontmatter.
describe('Passo 1: escritor-agente com cerca, sem teto de custo', () => {
  afterEach(() => {
    delete process.env.PLOT_LIVROS_DIR
    delete process.env.PLOT_DADOS_DIR
  })

  it('o prompt é curto, sem frontmatter, sem lista sensorial e sem idioma fixo', () => {
    expect(instrucoesEscritor).toMatch(/^# Escritor$/m)
    expect(instrucoesEscritor).toContain('rascunho.md')
    expect(instrucoesEscritor).not.toContain('ERRADO/CERTO')
    expect(instrucoesEscritor).not.toContain('escrita pelo avesso')
    expect(instrucoesEscritor).toContain('a VOZ diz como o narrador soa e pensa')
    expect(instrucoesEscritor).toContain('<!-- ecos')
    expect(instrucoesEscritor).toContain('blockers')
    expect(instrucoesEscritor).not.toContain('terceiro-tempo:')
    expect(instrucoesEscritor).not.toContain('FECHA EM')
    expect(instrucoesEscritor).not.toContain('maçaneta')
    expect(instrucoesEscritor).not.toContain('zumbido')
    expect(instrucoesEscritor).not.toContain('português')
    expect(instrucoesEscritor).toContain('no idioma do livro')
    expect(instrucoesEscritor).toContain('Quando o capítulo pede interação de casal')
    expect(instrucoesEscritor.endsWith('por ato em cena.')).toBe(true)
  })

  it('o modo chamada única compartilha o corpo e difere só na entrega (sem ferramentas, capítulo na resposta)', () => {
    expect(instrucoesEscritorUnica).toContain('chamada única, sem ferramentas')
    expect(instrucoesEscritorUnica).toContain('Devolva o capítulo completo na sua resposta')
    expect(instrucoesEscritorUnica).not.toContain('rascunho.md')
    expect(instrucoesEscritorUnica).toContain('## Ofício da cena')
    expect(instrucoesEscritorUnica).toContain('a VOZ diz como o narrador soa e pensa')
  })

  it('os pedidos do agente apontam os caminhos da pasta de trabalho, sem embutir o dossiê', () => {
    const escrita = pedidoEscritorAgente('/tmp/pasta-agente', 3400)
    expect(escrita).toContain('/tmp/pasta-agente/dossie.md')
    expect(escrita).toContain('/tmp/pasta-agente/indice.md')
    expect(escrita).toContain('/tmp/pasta-agente/rascunho.md')
    expect(escrita).toContain('por volta de 3400 palavras')
    expect(pedidoEscritorAgente('/tmp/pasta-agente')).not.toContain('por volta de')
    const reescrita = pedidoReescritaAgente('/tmp/pasta-agente', 'F1: erro de continuidade')
    expect(reescrita).toContain('F1: erro de continuidade')
    expect(reescrita).toContain('/tmp/pasta-agente/rascunho.md')
  })

  it('a cerca nega escrita no livro, leitura de rascunhos/pareceres e dos capítulos de ordem maior ou igual', async () => {
    const raiz = await pastaTemp('passo1-cerca')
    process.env.PLOT_LIVROS_DIR = raiz
    process.env.PLOT_DADOS_DIR = join(raiz, 'dados')
    await criarLivro(raiz)
    const pastaLivro = join(raiz, LIVRO).replaceAll('\\', '/')
    const settings = JSON.parse(await settingsEscritorAgente(LIVRO, 'P01')) as {
      permissions: { allow: string[]; deny: string[] }
    }
    expect(settings.permissions.allow).toContain('Read(**)')
    expect(settings.permissions.deny).toContain(`Write(//${pastaLivro}/**)`)
    expect(settings.permissions.deny).toContain(`Edit(//${pastaLivro}/**)`)
    expect(settings.permissions.deny).toContain(`Read(//${pastaLivro}/rascunhos/**)`)
    expect(settings.permissions.deny).toContain(`Read(//${pastaLivro}/pareceres/**)`)
    expect(settings.permissions.deny).toContain(`Read(//${pastaLivro}/.git/**)`)
    expect(settings.permissions.deny).toContain(`Read(//${pastaLivro}/manuscrito/P01.md)`)
    expect(settings.permissions.deny).toContain(`Read(//${pastaLivro}/manuscrito/P02.md)`)
    // Plano declarado com recorte: o arquivo inteiro traz os capítulos futuros e fica fechado.
    expect(settings.permissions.deny).toContain(`Read(//${pastaLivro}/planejamento/MAPA.md)`)
    expect(settings.permissions.deny).toContain(`Grep(//${pastaLivro}/planejamento/MAPA.md)`)
  })

  it('o indice lista o planejamento declarado e os capitulos aceitos anteriores com caminho absoluto', async () => {
    const raiz = await pastaTemp('passo1-indice')
    process.env.PLOT_LIVROS_DIR = raiz
    process.env.PLOT_DADOS_DIR = join(raiz, 'dados')
    await criarLivro(raiz)
    const pastaLivro = join(raiz, LIVRO).replaceAll('\\', '/')
    const indice = await montarIndiceAgente(LIVRO, 'P02')
    expect(indice).toContain(`${pastaLivro}/manuscrito/P01.md`)
    // Plano com recorte: o índice diz que o recorte está no dossiê e não dá o caminho do arquivo inteiro.
    expect(indice).toContain('planejamento/MAPA.md')
    expect(indice).not.toContain(`${pastaLivro}/planejamento/MAPA.md`)
    expect(indice).toContain('já no dossie.md')
    expect(indice).not.toContain(`${pastaLivro}/manuscrito/P02.md`)
  })

  it('auditor factual e auditor: plan_omission e falha de plano só para o que o plano fixa', () => {
    for (const instrucoes of [instrucoesAuditorFactual, instrucoesAuditor]) {
      expect(instrucoes).toContain('Exemplo entre parênteses, lista de objetos ou de detalhes ilustrativos e proporção entre cenas')
      expect(instrucoes).toContain('o que acontece, a causa, quem sabe o quê e o estado no fim')
    }
    expect(instrucoesAuditorFactual).toContain('nunca é `required` nem vira `plan_omission`')
    expect(instrucoesAuditor).toContain('a ausência deles não é falha de plano nem apontamento `required`')
  })

  it('a contagem do aceite usa só a prosa depois de separarCamadaZero (inclusive frontmatter cercado)', () => {
    const entrada = [
      '```yaml',
      '---',
      'terceiro-tempo: "medo no corredor"',
      'calculo: |',
      '  FAZ abre a porta do laboratório e conta as palavras do cálculo inteiro aqui',
      '---',
      '```',
      '',
      'Caio não respondeu quando entrei na sala com o copo ainda morno na mão.',
    ].join('\n')
    const { prosa, camadaZero } = separarCamadaZero(entrada)
    expect(camadaZero).toContain('terceiro-tempo:')
    expect(contarPalavras(prosa)).toBe(14)
    expect(contarPalavras(prosa)).toBeLessThan(contarPalavras(entrada))
  })

  it('o aviso de tamanho lista as cenas do plano e nomeia o resumo; mínimo firme, sem tolerância para baixo', () => {
    const aviso = avisoAbaixoDoMinimo('P02', 2300, { min: 3000, max: 3400 }, ['s1', 's2'])
    expect(aviso).toContain('Cenas do plano: s1, s2')
    expect(aviso).toContain('alguma parte foi contada em resumo onde pedia cena')
    expect(aviso).toContain('extensão abaixo do mínimo (2300 palavras; faixa 3000–3400) depois das expansões')
    const pedido = pedidoExpansaoAgente('/tmp/pasta-agente', { min: 3000, max: 3400 }, 'um dois três', ['s1', 's2'])
    expect(pedido).toContain('Cenas do plano: s1, s2')
    expect(pedido).toContain('desenvolva em cena a que ficou em resumo')
    expect(pedidoExpansaoAgente('/tmp/pasta-agente', { min: 3000, max: 3400 }, 'um dois três')).not.toContain('Cenas do plano:')
  })
})

// Decisão do autor (09/12/2026): pedir acima do que se quer, para o texto chegar ao mínimo sem expansão.
describe('tamanho pedido ao escritor', () => {
  it('pede 1,3 × o mínimo, arredondado para a centena acima, e nunca menos que o máximo da faixa', () => {
    expect(tamanhoPedidoAoEscritor({ min: 2600, max: 3000 })).toBe(3400)
    expect(tamanhoPedidoAoEscritor({ min: 3000, max: 3400 })).toBe(3900)
    expect(tamanhoPedidoAoEscritor({ min: 1000, max: 2000 })).toBe(2000)
  })
})
