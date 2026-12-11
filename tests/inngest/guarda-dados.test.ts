import { mkdtempSync, rmSync, symlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { validarPastaDeDadosDeProva } from '../../src/inngest/guarda-dados'
import { pastaDeDados } from '../../src/config'

const originais = { prova: process.env.PLOT_INNGEST_PROVA, dados: process.env.PLOT_DADOS_DIR, proibida: process.env.PLOT_PASTA_DE_DADOS_PROIBIDA }

afterEach(() => {
  for (const [chave, valor] of [['PLOT_INNGEST_PROVA', originais.prova], ['PLOT_DADOS_DIR', originais.dados], ['PLOT_PASTA_DE_DADOS_PROIBIDA', originais.proibida]] as const) {
    if (valor === undefined) delete process.env[chave]
    else process.env[chave] = valor
  }
})

describe('guarda de dados da prova Inngest', () => {
  it('aborta sem PLOT_DADOS_DIR explícito', () => {
    expect(() => validarPastaDeDadosDeProva({})).toThrow(/não definida/)
  })

  it('aborta quando o caminho resolve dentro da pasta proibida declarada', () => {
    const env = { PLOT_PASTA_DE_DADOS_PROIBIDA: '/tmp/outro-motor' }
    expect(() => validarPastaDeDadosDeProva({ ...env, PLOT_DADOS_DIR: '/tmp/outro-motor/.dados' }))
      .toThrow(/não pode apontar para a pasta de dados proibida/)
    expect(() => validarPastaDeDadosDeProva({ ...env, PLOT_DADOS_DIR: '/tmp/outro-motor/../outro-motor/.dados' }))
      .toThrow(/não pode apontar para a pasta de dados proibida/)
  })

  it('aceita uma pasta temporária explícita', () => {
    expect(validarPastaDeDadosDeProva({ PLOT_DADOS_DIR: '/tmp/plot-motor-inngest-prova/dados' }))
      .toBe('/tmp/plot-motor-inngest-prova/dados')
  })

  it('pastaDeDados também aborta no caminho proibido e sem variável na prova', () => {
    process.env.PLOT_INNGEST_PROVA = '1'
    process.env.PLOT_PASTA_DE_DADOS_PROIBIDA = '/tmp/outro-motor'
    process.env.PLOT_DADOS_DIR = '/tmp/outro-motor/.dados'
    expect(() => pastaDeDados()).toThrow(/não pode apontar para a pasta de dados proibida/)
    delete process.env.PLOT_DADOS_DIR
    expect(() => pastaDeDados()).toThrow(/não definida/)
  })

  it('aborta quando um symlink em /tmp aponta para dentro da pasta proibida', () => {
    const dir = mkdtempSync(join(tmpdir(), 'guarda-symlink-'))
    const proibida = mkdtempSync(join(tmpdir(), 'guarda-proibida-'))
    try {
      const link = join(dir, 'atalho')
      symlinkSync(proibida, link)
      const env = { PLOT_PASTA_DE_DADOS_PROIBIDA: proibida }
      expect(() => validarPastaDeDadosDeProva({ ...env, PLOT_DADOS_DIR: link })).toThrow(/não pode apontar para a pasta de dados proibida/)
      expect(() => validarPastaDeDadosDeProva({ ...env, PLOT_DADOS_DIR: join(link, 'subpasta-inexistente') }))
        .toThrow(/não pode apontar para a pasta de dados proibida/)
    } finally {
      rmSync(dir, { recursive: true, force: true })
      rmSync(proibida, { recursive: true, force: true })
    }
  })
})
