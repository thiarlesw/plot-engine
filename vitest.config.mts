import { defineConfig } from 'vitest/config'

// Os testes de integração sobem o servidor Inngest e a app com CLIs falsas; com a máquina ocupada passam de 5 s.
// `globalSetup` isola o /tmp da rodada e falha se sobrar pasta `plot-motor-*`; `setupFiles` remove as de cada arquivo.
export default defineConfig({
  test: {
    // Os testes de Inngest sobem `inngest start` (8288) e a app (4112): arquivos
    // em paralelo disputariam as portas.
    fileParallelism: false,
    testTimeout: 30_000,
    hookTimeout: 30_000,
    globalSetup: ['tests/helpers/global-tmp.ts'],
    setupFiles: ['tests/helpers/limpar-tmp.ts'],
  },
})
