// Testes da API pura de revisão (portados para vitest).
import { describe, expect, it } from "vitest";
import { aplicarRevisaoPura, type Edicao, type Revisao } from "../src/livro/revisao";

const revisao = (edicoes: Edicao[], blockers: string[] = []): Revisao => ({ edicoes, blockers });
const edicao = (findingId: string, antes: string, depois: string): Edicao => ({ findingId, antes, depois });

describe("API pura de revisão", () => {
  it("descarta âncora ausente sem impedir as demais edições", () => {
    const resultado = aplicarRevisaoPura(
      revisao([edicao("ausente", "não existe", "x"), edicao("presente", "cais", "porto")]),
      "No cais.", [], 1,
    );
    expect(resultado.texto).toBe("No porto.");
    expect(resultado.descartadas.map(({ edicao }) => edicao.findingId)).toEqual(["ausente"]);
  });

  it("descarta âncora duplicada", () => {
    const resultado = aplicarRevisaoPura(revisao([edicao("dup", "cais", "porto")]), "cais e cais.", [], 1);
    expect(resultado.texto).toBe("cais e cais.");
    expect(resultado.descartadas[0]?.motivo).toContain("mais de uma vez");
  });

  it("descarta ambas as edições sobrepostas e aplica as demais", () => {
    const resultado = aplicarRevisaoPura(revisao([
      edicao("sobre1", "abc", "X"), edicao("sobre2", "bcd", "Y"), edicao("restante", "fim", "final"),
    ]), "abcd fim", [], 1);
    expect(resultado.texto).toBe("abcd final");
    expect(resultado.descartadas.map(({ edicao }) => edicao.findingId)).toEqual(["sobre1", "sobre2"]);
  });

  it("localiza no original e aplica lote da direita para a esquerda", () => {
    const resultado = aplicarRevisaoPura(revisao([
      edicao("esq", "um", "primeiro"), edicao("dir", "três", "terceiro"),
    ]), "um dois três", [], 1);
    expect(resultado.texto).toBe("primeiro dois terceiro");
  });

  it("candidato abaixo do mínimo não é rejeitado só por isso", () => {
    const resultado = aplicarRevisaoPura(revisao([edicao("corta", "um dois", "um")]), "um dois três quatro cinco seis sete oito nove dez", [], 20);
    expect(resultado.texto).toBe("um três quatro cinco seis sete oito nove dez");
    expect(resultado.tamanho.valido).toBe(true);
  });

  it("retorna IDs obrigatórios pendentes, inclusive quando a edição foi descartada", () => {
    const resultado = aplicarRevisaoPura(revisao([edicao("R1", "não existe", "x")]), "texto", ["R1", "R2"], 1);
    expect(resultado.pendentesObrigatorios).toEqual(["R1", "R2"]);
  });

  it("blocker satisfaz o ID obrigatório pendente", () => {
    const resultado = aplicarRevisaoPura(revisao([], ["R1: impossível corrigir com segurança"]), "texto", ["R1"], 1);
    expect(resultado.pendentesObrigatorios).toEqual([]);
  });
});

// Achado 7 da auditoria contra o Bun (06/12/2026): o tamanho era só aviso no Bun (registro.js:76-105).
describe("extensão na revisão: aviso, não trava", () => {
  const texto = "um dois três quatro cinco seis sete oito nove dez";

  it("edição que encolhe mais de 10% é aplicada, com aviso", () => {
    const resultado = aplicarRevisaoPura(revisao([edicao("F1", "um dois três", "um")]), texto, ["F1"], 1);
    expect(resultado.texto).toBe("um quatro cinco seis sete oito nove dez");
    expect(resultado.tamanho).toMatchObject({ valido: true, aviso: expect.stringMatching(/encolheu mais de 10%/) });
    expect(resultado.pendentesObrigatorios).toEqual([]);
  });

  it("edição que aumenta mais de 10% é aplicada, com aviso", () => {
    const resultado = aplicarRevisaoPura(revisao([edicao("F1", "dez", "dez onze doze")]), texto, ["F1"], 1);
    expect(resultado.tamanho).toMatchObject({ valido: true, aviso: expect.stringMatching(/aumentou mais de 10%/) });
  });

  it("o piso do mínimo só recusa com exigirMinimo (correção de ato)", () => {
    const corte = revisao([edicao("F1", "um dois", "um")]);
    expect(aplicarRevisaoPura(corte, texto, ["F1"], 10).tamanho.valido).toBe(true);
    expect(aplicarRevisaoPura(corte, texto, ["F1"], 10, { exigirMinimo: true }).tamanho).toMatchObject({ valido: false, motivo: expect.stringMatching(/abaixo do mínimo/) });
  });
});

describe("base formal na revisão", () => {
  it("descarta edição que introduz dois-pontos na narração em pt-BR, e aceita horário", () => {
    const base = "Às seis e meia ele saiu do corredor.";
    const violacao = aplicarRevisaoPura(
      revisao([edicao("R1", "ele saiu do corredor", "ele pensou: precisa sair")]),
      base,
      ["R1"],
      1,
      { idioma: "pt-BR" },
    );
    expect(violacao.texto).toBe(base);
    expect(violacao.aplicadas).toEqual([]);
    expect(violacao.descartadas).toHaveLength(1);
    expect(violacao.descartadas[0]?.motivo).toContain("base formal");
    expect(violacao.pendentesObrigatorios).toEqual(["R1"]);

    const horario = aplicarRevisaoPura(
      revisao([edicao("R2", "seis e meia", "06:30")]),
      base,
      ["R2"],
      1,
      { idioma: "pt-BR" },
    );
    expect(horario.texto).toBe("Às 06:30 ele saiu do corredor.");
    expect(horario.descartadas).toEqual([]);
    expect(horario.pendentesObrigatorios).toEqual([]);
  });
});
