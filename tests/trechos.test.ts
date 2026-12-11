// Testes de trechos alterados (portados para vitest).
import { expect, test } from "vitest";
import { buildChangedSpans, pedidoDeTrechosAlterados, vincularFindingsAosTrechos } from "../src/livro/trechos";

test("diff mantém as posições após inserção e marca corte sem parágrafo novo", () => {
  const between = "A\nB\nC\nD\nE\nF\nG\nH\n";
  const base = `início\nantiga\n${between}corte\nsegue\nfim`;
  const candidate = `início\nnova\ninserção\n${between}segue\nfim`;
  const spans = buildChangedSpans(base, candidate);
  expect(spans).toEqual([
    {
      spanId: "T001", baseLines: { start: 2, endExclusive: 3 }, candidateLines: { start: 2, endExclusive: 4 },
      before: "antiga", after: "nova\ninserção",
    },
    {
      spanId: "T002", baseLines: { start: 11, endExclusive: 12 }, candidateLines: { start: 12, endExclusive: 12 },
      before: "corte", after: "",
    },
  ]);
  expect(buildChangedSpans(base.replaceAll("\n", "\r\n"), candidate)).toEqual(spans);
  expect(buildChangedSpans(base, candidate.replace("nova", "outra"))[0].after).toBe("outra\ninserção");
});

test("pedido de reauditoria lista todos os trechos e os findings ligados", () => {
  const base = "sem mudança\nproblema antigo\nfim";
  const candidate = "sem mudança\nproblema corrigido\nfim\nnovo";
  const spans = vincularFindingsAosTrechos(
    buildChangedSpans(base, candidate),
    [{
      id: "R1", evidence: { kind: "candidate", quote: "problema corrigido" },
    }],
    base,
    candidate,
  );
  const pedido = pedidoDeTrechosAlterados(spans);
  expect(pedido).toContain('"spanId":"T001"');
  expect(pedido).toContain('"spanId":"T002"');
  expect(pedido).toContain('"findings":["R1"]');
  expect(pedido).toContain('"findings":[]');
  expect(pedido).toContain('status \"ok\"');
  expect(pedido).toContain('"status":"finding"');
});

test("finding do parecer anterior cita o texto antes da revisão e liga ao trecho que o substituiu", () => {
  const base = "abertura\nfrase com defeito\nmeio\nfrase intacta\nfim";
  const candidate = "abertura\nfrase refeita\nmeio\nfrase intacta\nfim";
  const spans = vincularFindingsAosTrechos(
    buildChangedSpans(base, candidate),
    [
      { id: "R1", evidence: { kind: "candidate", quote: "frase com defeito" } },
      { id: "R2", evidence: { kind: "candidate", quote: "frase intacta" } },
    ],
    base,
    candidate,
  );
  expect(spans).toHaveLength(1);
  expect(spans[0].findings).toEqual(["R1"]);
});

test("o pedido traz a regra única de changedSpanChecks e um exemplo de uma linha", () => {
  const pedido = pedidoDeTrechosAlterados(buildChangedSpans("a\nb", "a\nc"));
  expect(pedido).toContain("de um finding listado nesse trecho (resolvido ou não)");
  expect(pedido).toContain("de um finding do parecer atual cuja citação (candidate ou comparison) toque as linhas do trecho");
  expect(pedido).toContain('Exemplo: {"spanId":"T001","status":"finding","findingId":"F1"}');
});
