
type Mudanca = { oldStart: number; oldEnd: number; newStart: number; newEnd: number };
type Linhas = { start: number; endExclusive: number };

export type TrechoAlterado = {
  spanId: string;
  baseLines: Linhas;
  candidateLines: Linhas;
  before: string;
  after: string;
  findings?: string[];
};

export type FindingReferenciado = {
  id: string;
  evidence?: { kind?: string; quote?: string };
  comparison?: Array<{ quote?: string }>;
};

function linhasDaCitação(texto: string, quote: string): Linhas | undefined {
  const inicio = texto.indexOf(quote);
  if (inicio < 0 || texto.indexOf(quote, inicio + 1) >= 0) return undefined;
  const fim = inicio + quote.length;
  const inicioLinha = texto.slice(0, inicio).split("\n").length;
  const fimLinha = texto.slice(0, fim).split("\n").length;
  return { start: inicioLinha, endExclusive: fimLinha + 1 };
}

function cruza(a: Linhas, b: Linhas): boolean {
  return a.start === a.endExclusive
    ? b.start < a.start && b.endExclusive >= a.start
    : a.start < b.endExclusive && b.start < a.endExclusive;
}

export function vincularFindingsAosTrechos(
  spans: readonly TrechoAlterado[],
  findings: readonly FindingReferenciado[],
  baseText: string,
  candidateText: string,
): TrechoAlterado[] {
  return spans.map(span => {
    const ligados = findings.filter(finding => {
      const quote = finding.evidence?.kind === "candidate" ? finding.evidence.quote : undefined;
      // A citação do parecer anterior vem do texto auditado (a base); a revisão costuma tê-la reescrito,
      // então ela só existe na base. A busca no candidato cobre a citação que ainda está no texto novo.
      const naBase = quote ? linhasDaCitação(baseText, quote) : undefined;
      const noCandidato = quote ? linhasDaCitação(candidateText, quote) : undefined;
      const comparacoes = (finding.comparison ?? []).some(item => {
        if (typeof item.quote !== "string") return false;
        const linhas = linhasDaCitação(baseText, item.quote);
        return Boolean(linhas && cruza(span.baseLines, linhas));
      });
      return Boolean(naBase && cruza(span.baseLines, naBase))
        || Boolean(noCandidato && cruza(span.candidateLines, noCandidato)) || comparacoes;
    }).map(finding => finding.id);
    return { ...span, findings: ligados };
  });
}

export function pedidoDeTrechosAlterados(spans: readonly TrechoAlterado[]): string {
  const lista = spans.map(({ spanId, before, after, findings = [] }) => ({
    spanId, before, after, findings,
  }));
  return [
    "# Trechos alterados",
    "Cada trecho tem um ID T###, distinto de IDs de cena e de finding.",
    "Os findings listados em cada trecho são os que as citações do parecer anterior ligam a ele.",
    JSON.stringify(lista),
    "Regra, para cada trecho: use status \"finding\" com o findingId de um finding listado nesse trecho (resolvido ou não)",
    "ou de um finding do parecer atual cuja citação (candidate ou comparison) toque as linhas do trecho.",
    "Use status \"ok\", sem findingId, somente quando nenhum dos dois existir.",
    'Devolva changedSpanChecks uma vez por trecho. Exemplo: {"spanId":"T001","status":"finding","findingId":"F1"}',
  ].join("\n");
}

// Alinha linhas iguais por Myers e agrupa edições contíguas em intervalos semiabertos.
function mudancas(a: string[], b: string[]): Mudanca[] {
  let start = 0;
  let endA = a.length;
  let endB = b.length;
  while (start < endA && start < endB && a[start] === b[start]) start++;
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) {
    endA--;
    endB--;
  }
  const n = endA - start;
  const m = endB - start;
  if (!n && !m) return [];
  const whole = () => [{ oldStart: start, oldEnd: endA, newStart: start, newEnd: endB }];
  if (!n || !m) return whole();
  const seen = new Set(a.slice(start, endA));
  if (!b.slice(start, endB).some(line => seen.has(line))) return whole();

  const insertion = (row: Map<number, number>, d: number, k: number) =>
    k === -d || (k !== d && (row.get(k - 1) ?? -Infinity) < (row.get(k + 1) ?? -Infinity));
  let frontier = new Map([[1, 0]]);
  const trace: Map<number, number>[] = [];
  for (let d = 0; d <= n + m; d++) {
    trace.push(frontier);
    const next = new Map<number, number>();
    for (let k = -d; k <= d; k += 2) {
      let x = insertion(frontier, d, k) ? frontier.get(k + 1)! : frontier.get(k - 1)! + 1;
      let y = x - k;
      while (x < n && y < m && a[start + x] === b[start + y]) {
        x++;
        y++;
      }
      next.set(k, x);
      if (x < n || y < m) continue;

      const changes: Mudanca[] = [];
      let span: Mudanca | undefined;
      for (let step = d; step > 0; step--) {
        const row = trace[step];
        const diagonal = x - y;
        const added = insertion(row, step, diagonal);
        const prevK = added ? diagonal + 1 : diagonal - 1;
        const prevX = row.get(prevK)!;
        const prevY = prevX - prevK;
        const oldStart = start + prevX;
        const newStart = start + prevY;
        const oldEnd = oldStart + (added ? 0 : 1);
        const newEnd = newStart + (added ? 1 : 0);
        if (span?.oldStart === oldEnd && span.newStart === newEnd) {
          span.oldStart = oldStart;
          span.newStart = newStart;
        } else {
          span = { oldStart, oldEnd, newStart, newEnd };
          changes.push(span);
        }
        x = prevX;
        y = prevY;
      }
      return changes.reverse();
    }
    frontier = next;
  }
  throw new Error("Alinhamento de linhas não encontrou o fim dos textos");
}

export function buildChangedSpans(baseText: string, candidateText: string): TrechoAlterado[] {
  const base = baseText.replace(/\r\n?/g, "\n").split("\n");
  const candidate = candidateText.replace(/\r\n?/g, "\n").split("\n");
  return mudancas(base, candidate).map(({ oldStart, oldEnd, newStart, newEnd }, i) => ({
    spanId: `T${String(i + 1).padStart(3, "0")}`,
    baseLines: { start: oldStart + 1, endExclusive: oldEnd + 1 },
    candidateLines: { start: newStart + 1, endExclusive: newEnd + 1 },
    before: base.slice(oldStart, oldEnd).join("\n"),
    after: candidate.slice(newStart, newEnd).join("\n"),
  }));
}
