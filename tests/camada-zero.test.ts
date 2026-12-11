import { describe, expect, it } from 'vitest'
import { conferirBaseFormal } from '../src/livro/base-formal'
import { separarCamadaZero } from '../src/livro/camada-zero'
import { contarPalavras } from '../src/livro/revisao'

describe('separação do frontmatter da Camada Zero', () => {
  it('separa terceiro-tempo e calculo na linha 1 e entrega só a prosa', () => {
    const entrada = [
      '---',
      'terceiro-tempo: "medo de perder quem segura a ponta"',
      'calculo: |',
      '  FAZ      abre o caderno na mesa',
      '  NÃO FAZ  nenhum — cena sem recusa',
      '  POR QUÊ  ainda confia no horário',
      '  MARCA    nenhuma',
      '  FECHA EM o apito do monitor na parede',
      '---',
      '',
      'Ele abriu a porta antes de o corredor esfriar.',
      '',
      '— Chegou cedo — disse Marta.',
    ].join('\n')

    const { prosa, camadaZero } = separarCamadaZero(entrada)
    expect(camadaZero).toBe(
      [
        '---',
        'terceiro-tempo: "medo de perder quem segura a ponta"',
        'calculo: |',
        '  FAZ      abre o caderno na mesa',
        '  NÃO FAZ  nenhum — cena sem recusa',
        '  POR QUÊ  ainda confia no horário',
        '  MARCA    nenhuma',
        '  FECHA EM o apito do monitor na parede',
        '---',
        '',
      ].join('\n'),
    )
    expect(prosa).toBe('Ele abriu a porta antes de o corredor esfriar.\n\n— Chegou cedo — disse Marta.')
    expect(conferirBaseFormal(prosa)).toEqual([])
    expect(contarPalavras(prosa)).toBe(15)
  })

  it('sem frontmatter segue normal e não confunde separador no meio da prosa', () => {
    const texto = 'Primeira linha.\n\n---\n\nSegunda linha.'
    const { prosa, camadaZero } = separarCamadaZero(texto)
    expect(camadaZero).toBeUndefined()
    expect(prosa).toBe(texto)
  })

  it('tolera quebra CRLF e linhas em branco antes do frontmatter, sem tratar --- sem YAML como bloco', () => {
    const semYaml = '---\nPrimeira frase sem chave.\n---\n\nSegunda.'
    expect(separarCamadaZero(semYaml)).toEqual({ prosa: semYaml })

    const comCrlf = '\r\n---\r\nterceiro-tempo: "x"\r\ncalculo: |\r\n  FAZ a\r\n---\r\n\r\nProsa.\r\n'
    const res = separarCamadaZero(comCrlf)
    expect(res.camadaZero).toBe('---\nterceiro-tempo: "x"\ncalculo: |\n  FAZ a\n---\n')
    expect(res.prosa).toBe('Prosa.\n')
  })

  it('separa bloco cercado no topo com ```yaml e --- internos (caso real de vazamento) e entrega só a prosa', () => {
    const entrada = [
      '```yaml',
      '---',
      'terceiro-tempo: "que o lugar cai no colo sem perguntar"',
      'calculo: |',
      '  CENA 1, A UTI',
      '  FAZ      Remi conta da máquina de cartão',
      '---',
      '```',
      '',
      '— A máquina do terceiro andar aceita cartão agora, Caio.',
    ].join('\n')

    const { prosa, camadaZero } = separarCamadaZero(entrada)
    expect(camadaZero).toBe(
      [
        '---',
        'terceiro-tempo: "que o lugar cai no colo sem perguntar"',
        'calculo: |',
        '  CENA 1, A UTI',
        '  FAZ      Remi conta da máquina de cartão',
        '---',
        '',
      ].join('\n'),
    )
    expect(prosa).toBe('— A máquina do terceiro andar aceita cartão agora, Caio.')
  })

  it('separa bloco cercado no topo com ```yaml sem --- internos, e preserva cerca sem YAML', () => {
    const semTracosInternos = [
      '```yaml',
      'terceiro-tempo: "x"',
      'calculo: |',
      '  FAZ a',
      '```',
      '',
      'Prosa limpa.',
    ].join('\n')

    const res = separarCamadaZero(semTracosInternos)
    expect(res.camadaZero).toBe('---\nterceiro-tempo: "x"\ncalculo: |\n  FAZ a\n---\n')
    expect(res.prosa).toBe('Prosa limpa.')

    const cercaSemYaml = '```yaml\nSem chave nenhuma aqui.\n```\n\nProsa.'
    expect(separarCamadaZero(cercaSemYaml)).toEqual({ prosa: cercaSemYaml })

    const cercaGenerica = '```\nObservação: não é frontmatter.\n```\n\nProsa.'
    expect(separarCamadaZero(cercaGenerica)).toEqual({ prosa: cercaGenerica })
  })
})
