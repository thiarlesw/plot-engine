// Lógica pura da revisão parcial: localizar as âncoras no texto de entrada, descartar âncora ausente ou repetida,
// descartar edições sobrepostas, aplicar de trás para frente, travas de tamanho.
// 06/12/2026, achado 7 da auditoria contra o Bun: a variação de extensão virou aviso, como no Bun (o tamanho só era
// cadeia-texto.js:1674). O piso do mínimo fica só onde não há outra conferência depois (revisão de ato): no capítulo, o
// mínimo é conferido no aceite, que pede expansão ao escritor (decisão do autor: 3000 palavras, conferidas pelo motor).
import { z } from "zod";
import { conferirBaseFormal, listaDeOcorrencias, type ConfigBaseFormal } from "./base-formal";

const edicaoSchema = z.object({
  findingId: z.string().min(1),
  antes: z.string().min(1),
  depois: z.string(),
}).strict();

export type Edicao = z.infer<typeof edicaoSchema>;

export const revisaoSchema = z.object({
  edicoes: z.array(edicaoSchema),
  blockers: z.array(z.string().min(1)),
  // A nota do autor não pede nada além do que as edições dos achados já fazem (07/12/2026, caso de um livro de ensaio).
  notaCoberta: z.boolean().optional(),
}).strict();

export type Revisao = z.infer<typeof revisaoSchema>;

/**
 * IDs que a revisão dá por cumpridos sem edição própria: só o `AUTOR`, quando há nota e o revisor a declara coberta pelas
 * edições dos achados. Antes disso, o revisor só tinha o blocker para dizer "nada a acrescentar", e o blocker virava a
 * pendência AUTOR que segurava o capítulo depois do `pass`. O Bun não tinha nota do autor no ciclo do capítulo: lá, todo
 * blocker parava a etapa (politica.js:2124-2132); a regra é do motor.
 */
export function idsCobertosPelaRevisao(revisao: Revisao, nota: string | undefined): string[] {
  return nota && revisao.notaCoberta === true ? ["AUTOR"] : [];
}

export type EdicaoAplicada = Edicao & {
  inicio: number;
  fim: number;
};

export type EdicaoDescartada = {
  findingId: string;
  edicao: Edicao;
  motivo: string;
};

export type ResultadoTamanhoRevisao = {
  valido: boolean;
  motivo?: string;
  /** Variação acima de 10%: só aviso, não recusa o lote. */
  aviso?: string;
  palavrasAntes: number;
  palavrasDepois: number;
  minimo: number;
};

export type ResultadoRevisao = {
  texto: string;
  aplicadas: EdicaoAplicada[];
  descartadas: EdicaoDescartada[];
  pendentesObrigatorios: string[];
  tamanho: ResultadoTamanhoRevisao;
};

export function contarPalavras(texto: string): number {
  const limpo = texto.trim();
  if (!limpo) return 0;
  const espacos = /\s+/gu;
  let palavras = 1;
  while (espacos.test(limpo)) palavras++;
  return palavras;
}

function localizarEdicoes(texto: string, edicoes: Edicao[]): {
  validas: EdicaoAplicada[];
  descartadas: EdicaoDescartada[];
} {
  const validas: EdicaoAplicada[] = [];
  const descartadas: EdicaoDescartada[] = [];
  for (const edicao of edicoes) {
    const inicio = texto.indexOf(edicao.antes);
    if (inicio < 0) {
      descartadas.push({ findingId: edicao.findingId, edicao, motivo: "âncora ausente no texto original" });
      continue;
    }
    if (texto.indexOf(edicao.antes, inicio + 1) >= 0) {
      descartadas.push({ findingId: edicao.findingId, edicao, motivo: "âncora encontrada mais de uma vez no texto original" });
      continue;
    }
    validas.push({ ...edicao, inicio, fim: inicio + edicao.antes.length });
  }

  const sobrepostas = new Set<EdicaoAplicada>();
  for (let i = 0; i < validas.length; i++) {
    for (let j = i + 1; j < validas.length; j++) {
      if (validas[i].inicio < validas[j].fim && validas[j].inicio < validas[i].fim) {
        sobrepostas.add(validas[i]);
        sobrepostas.add(validas[j]);
      }
    }
  }
  for (const edicao of validas) {
    if (sobrepostas.has(edicao)) {
      descartadas.push({ findingId: edicao.findingId, edicao, motivo: "edição sobreposta a outra edição" });
    }
  }
  return {
    validas: validas.filter(edicao => !sobrepostas.has(edicao)),
    descartadas,
  };
}

function validarTamanho(atual: string, anterior: string, minimo: number, exigirMinimo: boolean): ResultadoTamanhoRevisao {
  const palavrasDepois = contarPalavras(atual);
  const palavrasAntes = contarPalavras(anterior);
  const aviso = palavrasDepois * 10 < palavrasAntes * 9
    ? `revisão encolheu mais de 10%: ${palavrasAntes} -> ${palavrasDepois}`
    : palavrasDepois * 10 > palavrasAntes * 11
      ? `revisão aumentou mais de 10%: ${palavrasAntes} -> ${palavrasDepois}`
      : undefined;
  // A faixa mínima é uma exigência apenas quando o candidato já a alcançava, e só onde ninguém confere depois.
  if (exigirMinimo && palavrasAntes >= minimo && palavrasDepois < minimo) {
    return { valido: false, motivo: `revisão abaixo do mínimo: ${palavrasDepois} < ${minimo}`, ...(aviso ? { aviso } : {}), palavrasAntes, palavrasDepois, minimo };
  }
  return { valido: true, ...(aviso ? { aviso } : {}), palavrasAntes, palavrasDepois, minimo };
}

export function aplicarRevisaoPura(
  revisao: Revisao,
  texto: string,
  requiredIds: string[],
  minimo: number,
  opcoes: { exigirMinimo?: boolean; idioma?: string; baseFormal?: ConfigBaseFormal } = {},
): ResultadoRevisao {
  const localizadas = localizarEdicoes(texto, revisao.edicoes);
  const descartadas = [...localizadas.descartadas];
  const validas: EdicaoAplicada[] = [];
  for (const edicao of localizadas.validas) {
    if (opcoes.idioma) {
      const formais = conferirBaseFormal(edicao.depois, opcoes.idioma, edicao.antes, opcoes.baseFormal);
      if (formais.length) {
        descartadas.push({
          findingId: edicao.findingId,
          edicao,
          motivo: `edição viola a base formal: ${listaDeOcorrencias(formais)}`,
        });
        continue;
      }
    }
    validas.push(edicao);
  }
  const aplicadas = [...validas].sort((a, b) => b.inicio - a.inicio);
  let resultado = texto;
  for (const edicao of aplicadas) {
    resultado = resultado.slice(0, edicao.inicio) + edicao.depois + resultado.slice(edicao.fim);
  }
  const editados = new Set(aplicadas.map(edicao => edicao.findingId));
  const pendentesObrigatorios = requiredIds.filter((id, indice) =>
    requiredIds.indexOf(id) === indice &&
    !editados.has(id) &&
    !revisao.blockers.some(blocker => blocker.startsWith(`${id}:`) && blocker.slice(id.length + 1).trim()),
  );
  return {
    texto: resultado,
    aplicadas,
    descartadas,
    pendentesObrigatorios,
    tamanho: validarTamanho(resultado, texto, minimo, opcoes.exigirMinimo ?? false),
  };
}

