# Plot Engine

[Português](README.md)

**The engine that finishes books.**

You plan the novel. It writes, checks, fixes, and remembers — from
chapter 1 to the last one, without losing the thread.

Every author who has tried writing a book with AI knows the scene:
chapter 3 comes out beautiful, chapter 9 forgets the protagonist's sister
died, and by chapter 14 everyone talks the same. The model isn't the
problem. The problem is that nobody is looking after the book as a whole.

Plot Engine does. It is not a clever prompt or a chat with memory: it is
a full literary production line — writer, auditors, reviser, act reader,
memory, and a receipt for everything — running on your own computer.

You hand it the plan, the narrator's voice, and the facts that must not
change. It writes chapter by chapter, sends each one to readers who
didn't write it, fixes only what is wrong, keeps track of what happened,
and commits to your book's git repository. When it's done, it delivers
the whole manuscript and an honest list of what is still your call.

It runs with the subscription CLIs you already pay for (`claude`, plus
`agy` if you want a second pair of eyes). No API meter running per token:
the limit is your subscription quota, and when it runs out the engine
simply sleeps until it comes back.

> The novel is still yours. The story, the characters, the direction: all
> of that comes from you. Plot Engine takes care of what usually sinks a
> long book — continuity, a voice that slips, the error nobody caught.

---

## The life of a chapter

Picture a small book: Nina has worked at Dora's bookshop for twelve years,
and in the back closet there is a box nobody opens. (That book exists,
invented, in [`exemplos/livro-minimo/`](exemplos/livro-minimo/).)

**Before spending a cent of quota,** the engine reads `livro.json`, opens
every file it points to, and checks that the chapter plan exists, that
the voice has real samples for the writer to hear, and that the plan has
enough material for the requested length. If something is missing, it
stops and says what.

**Then it builds the dossier:** Nina's voice, the bookshop's canon, the
chapter plan, what has happened so far, who knows what, the open threads,
passages from earlier chapters where the box or Dora already appeared,
and the end of the previous chapter so the scene picks up where it left
off.

**The writer enters the book folder** as an agent with almost every door
locked. It can reread accepted chapters, but not the next ones, nor their
plans. It writes today's chapter without peeking at tomorrow's. Each time
it saves the draft, it gets the word count and the requested range.

**Then the text goes to someone who didn't write it.** A code sieve looks
for the habits of machine prose. The factual auditor checks that Dora
didn't age ten years, that the key is still in the drawer, that Nina
doesn't know something she never saw. The voice auditor checks that Nina
still sounds like Nina in the last paragraph, not just the first. Every
problem comes with the exact sentence that proves it, and the engine
verifies the quote.

**The reviser does not rewrite the chapter.** It swaps the wrong passage
for the right one, and only that. Then a new read confirms the fix landed
and didn't break the neighboring paragraph.

**You decide.** Accept, ask for another round with a note, discard, or
hand in a copy you edited yourself. In autonomous mode, the engine
accepts on its own what passed clean and is the right length, and stops
only when it reaches something that is yours to decide.

**On acceptance,** a registrar reads the final text and records what
changed in the story, always with the sentence that proves it. The
chapter becomes a commit. The next chapter is born knowing all of it.

And when the first act closes, someone reads every chapter in sequence.

---

## Readers in layers

Asking a model to "revise my chapter" usually yields sanded-down prose,
no edges, no voice. Here nobody revises in the dark: each reader looks at
one thing only, and every note arrives with the sentence that proves it.
No proof, no note.

**The factual auditor** is the suspicious reader. It checks the plan, the
canon, the chronology, the counting of days and hours, where each object
is, and what each character knows at that moment. If a turn of the story
depends on a way out the text itself offered and the character ignored,
it flags it.

**The voice auditor** is the book's ear. It checks register, rhythm, and
each character's speech against the voice file. And it has three
favorite prey it never lets go:

- **recitation** — the narrator reading their own profile aloud ("I've
  always been like this…");
- **register drift** — the chapter that opens in the right voice and ends
  sounding like anyone;
- **profile tic** — a character trait repeated until it becomes a joke.

Beyond those, it has a ceiling: at most six required findings per
chapter. A reader who flags twenty things isn't helping, they're erasing
the book.

**The act review** is the reader nobody usually has. It reads the whole
stretch, chapter after chapter, and sees what no single chapter shows: the
arc that didn't move, the forgotten promise, the same image showing up in
four chapters in a row. It fixes what is an error and writes a **letter
to the writer** that the next chapters receive: what to carry forward,
what to stop repeating.

**The second reader** comes from another model family, `agy`. It reads
the same act after the fixes, because a model can't see its own habits.
If it isn't available, the book goes on without it.

**At the end,** a read of the whole book decides whether it closes clean.

### Against the machine smell

Plot Engine's anti-AI isn't a detector. It's craft.

- **The sieve** is plain code, zero cost: it hunts the air conditioner
  humming in every scene, the beeps, the door handle, the "it wasn't fear,
  it was relief", the "not only X, but Y", the same concrete word coming
  back three times, the stacked "almost" and "maybe". It becomes a lead
  for the voice auditor. (Its patterns are Portuguese for now.)
- **The voice auditor** catches what survives any surface rewrite: the
  narrator who explains themselves, the voice that fades, the tic.
- **The structure** does the rest: whoever writes never judges, the act
  review hunts patterns that repeat across chapters, and the second reader
  has different habits, so it sees the first one's.

An external AI detector approves or rejects nothing here. An authorship
classifier is a hint, and prose is judged by reading.

---

## A book that remembers itself

Memory is what separates a book from a pile of chapters.

After each acceptance, the **registrar** records facts, threads,
promises, dated commitments, and who learned what — each item with the
sentence from the text that proves it. A fact your canon didn't have goes
to `fatos-novos.md`, and only you decide whether it moves up into
`CANON.md`.

From that, the engine builds five memory pages for each new chapter: the
**repertoire** of gestures and images that have come back, the
**timeline**, **who knows what**, **open threads and promises**, and
**agreements already spoken**. A per-paragraph search index brings
**echoes** from earlier chapters where those characters and things
already appeared. And there are **reminders**: a thread stalled for too
many chapters, a character who vanished without explanation.

---

## What it handles on its own

A book takes hours. In that time, the quota runs out, the power drops, the
model answers crooked. You can go to sleep: Plot Engine was built not to
wake you for nothing, and never to pay twice for the same call.

- **Out of quota?** The run sleeps in Inngest until the time the CLI itself
  said the quota returns, then carries on. With no time given, it waits
  from 15 minutes to 2 hours, growing.
- **The PC died mid-call?** The step is repeated when the engine returns,
  and the call that was already paid isn't paid again: every call becomes
  a receipt.
- **The server died too?** Resuming notices the orphaned run, cancels the
  zombie, and continues with the same receipts.
- **The model answered in the wrong format?** It gets its own answer back
  with the error pointed out and fixes only the form, without losing what
  it found.
- **A short chapter?** Up to two expansions and up to two rewrites from
  scratch, always inside the range you set.
- **A suspended account?** It stops calling that CLI until you release it.

## And what it insists on asking you

- The **first chapter of each narrator**, because it becomes the yardstick
  for the voice of the ones after it.
- Anything that is **taste, direction, or cost**.
- At the end, **`RELATORIO-FINAL.md`**: risks and taste calls the reviews
  raised, optional findings left open, new facts for the canon, length
  warnings.

---

## For those who write and those who publish

**Every decision leaves a trail.** Each accepted chapter is a commit. Each
round has its draft and report saved inside the book. You can tell what
changed, when, and why — including what the engine wanted to change and
didn't.

**The voice belongs to the book, not the model.** The writer aims at the
real samples you put in the voice file, and the first read of each
narrator is yours.

**The canon is protected.** Nothing enters it without you, and
contradicting it is always an error to fix.

**Cost is visible.** A route sums tokens and cost reported by the CLIs,
per chapter and per role.

**Length is respected.** The engine never accepts a chapter below the
minimum you asked for.

---

## What you bring

Plot Engine starts where planning ends.

1. **Conceiving and planning** is yours: premise, characters, conflicts,
   arcs, what happens in each chapter.
2. **Preparing for the engine** is organizing that into a few files. The
   skill [`fundar-plot-engine`](skills/fundar-plot-engine/SKILL.md) (in
   Portuguese) guides this step, without inventing anything in the story.
3. **Executing** is its job.

The files are few and need to be good:

- **`VOZ.md`** — a short portrait of how the narrator tells and **three to
  five prose samples from them**, as blockquotes. A good sample beats any
  list of rules.
- **`CANON.md`** — the facts that must not be invented, with a characters
  section.
- **A plan per chapter** — what happens, why, who knows what at the start
  and at the end.
- **`livro.json`** — the map that ties everything together: files, word
  range, who narrates, intimate scenes, where each act ends.
- **Git** — the book folder is a repository, with its first commit made.

Complete invented example that passes the check:
[`exemplos/livro-minimo/`](exemplos/livro-minimo/). The format in detail:
[docs/formato-do-livro.md](docs/formato-do-livro.md) (Portuguese).

---

## Who does what

One CLI call at a time, across the whole engine. Source of truth:
`src/livro/chamada.ts`.

| Role | The job | Model | Max time |
|---|---|---|---|
| Writer | Writes the chapter inside the book folder, with almost every door locked | `claude` opus, high effort | 20 min |
| Intimacy | Develops only the intimate scenes the plan asks for; edits, doesn't rewrite | `claude` opus, medium | 20 min |
| Factual auditor | Plan, canon, chronology, point of view, who knows what | `claude` sonnet, medium | 20 min |
| Voice auditor | Voice, register, rhythm, recitation, drift, tics — with a ceiling | `claude` opus, medium | 20 min |
| Reviser | Swaps only the flagged passage; the engine picks the strength (light, normal, strong) | `claude` opus, medium to high | 20 min |
| Re-read auditor | Checks that an act fix landed without breaking anything | `claude` sonnet, medium | 20 min |
| Act reviewer | Reads the whole act in sequence, read-only, and writes the letter | `claude` opus, high | 45 min |
| Second reader | The same act, another model family; never blocks the book | `agy` (`gemini-4-neon-high`) | 45 min |
| Registrar | Updates the book's memory from the accepted text | `claude` sonnet, medium | 20 min |

Each role in detail: [docs/papeis.md](docs/papeis.md) (Portuguese).

---

## Under the hood, for engine lovers

- **Local Inngest with `connect`.** Three functions — `capitulo`,
  `revisao-de-ato`, `livro`. The app opens an outbound WebSocket and
  registers itself.
- **Named steps, state in SQLite.** Each stage is a stable `step.run`.
  Supervised mode ends the run while it waits for you and resumes with
  the same id when you decide — no process left hanging.
- **Receipts.** Exact prompt, raw answer, and usage for every call. An
  invalid answer is marked and never reused.
- **Validate after paying, before saving.** JSON goes through Zod and
  literary rules — exact quotes, prefixes, ceilings — before it becomes
  state.
- **Agents fenced by generated permissions.** The writer doesn't write
  into the book, doesn't read the future, doesn't read drafts, reports,
  or `.git`. The act reviewer only reads. The second reader runs in a
  sandbox, with no writes, commands, web, or MCP.
- **Word-count hook.** The writer sees the draft's word count at every
  save, without gaining shell access.
- **FTS5 memory,** per paragraph, accent-insensitive, isolated per book.
- **Only `127.0.0.1`,** with `Host` and `Origin` checks on every route.
- **73 test files** with fake CLIs that spend no quota: 55 unit and 18
  integration files that boot real Inngest and app servers.

The full architecture: [docs/arquitetura.md](docs/arquitetura.md)
(Portuguese).

---

## Where it doesn't reach yet

- **Language.** Born and tested on Brazilian Portuguese fiction narrated
  in the first person. The book declares its language and the engine
  writes and audits in it, but the anti-AI sieve and the formal base are
  still Portuguese.
- **Speed.** One CLI at a time, always. A book takes hours, and without
  quota it waits. Without a subscription, there's nothing to write with.
- **Autonomy.** Taste, direction, and cost stay with you, on purpose.
- **Network.** It's local with no login: its protection is listening only
  on `127.0.0.1`. Don't expose it to the internet.

---

## First steps

You need **Node.js 22** (`>=22.13.0`), **git**, and the **`claude`** CLI
signed in on a subscription. **`inngest`** comes along. **`agy`** is
optional.

```sh
npm ci
npm run build
```

In two terminals (variables in [`.env.example`](.env.example)):

```sh
# Terminal 1: local Inngest, dashboard at http://127.0.0.1:8288
npm run inngest

# Terminal 2: the engine, at http://127.0.0.1:4112
export PLOT_LIVROS_DIR=/path/to/the/books/folder
export PLOT_DADOS_DIR=/path/outside/the/books
npm start
```

```sh
curl -s http://127.0.0.1:4112/plot/saude
# {"ok":true,...,"conexaoInngest":"ACTIVE"}

curl -s -X POST http://127.0.0.1:4112/plot/livros \
  -H 'content-type: application/json' \
  -d '{"livro":"livro-minimo"}'
```

Use `127.0.0.1`, not `localhost`. Step-by-step operation:
[docs/operacao.md](docs/operacao.md) (Portuguese).

### Main routes

| Route | For |
|---|---|
| `POST /plot/livros` | Writes the whole book, from scratch or from where it stopped |
| `GET /plot/livros/:livro` | Where it is, what it's writing, whether it's waiting for quota |
| `GET /plot/livros/:livro/consumo` | Tokens and cost per chapter and per role |
| `POST /plot/livros/:livro/pausar` · `/retomar` | Pause at the next safe point; resume |
| `POST /plot/capitulos` | A single chapter, supervised or autonomous |
| `POST /plot/decidir` | `aceitar`, `nova-rodada` with a note, or `descartar` |
| `POST /plot/revisoes-de-ato` | Review of one act or the whole book |
| `GET /plot/runs` · `/plot/runs/:id` | The official state of each run |
| `POST /plot/runs/:id/retomar` · `/cancelar` | Resume with receipts, or cancel |
| `POST /plot/limpar-indisponibilidade` | Release a CLI after fixing the account |
| `GET /plot/saude` | Whether the engine and Inngest are talking |

---

## Small glossary

| Term | What it is |
|---|---|
| Dossier | Everything the writer and auditors get about the chapter |
| Finding | A problem flagged by an auditor, always with the sentence that proves it |
| Re-audit | The read that checks the fix |
| Receipt | The record of a paid call, so it's never paid twice |
| Act | A stretch of the book that ends in a sequential read |
| Letter to the writer | The act review's message to the next chapters |
| Calibration | The pause at the first chapter of each narrator |

---

## Documentation

| File | For |
|---|---|
| [docs/arquitetura.md](docs/arquitetura.md) | Inngest, steps, receipts, quota, resume |
| [docs/papeis.md](docs/papeis.md) | What each role does and doesn't do |
| [docs/formato-do-livro.md](docs/formato-do-livro.md) | `livro.json`, references, acts, the check |
| [docs/operacao.md](docs/operacao.md) | Start, fire, decide, resume, cancel |
| [skills/fundar-plot-engine](skills/fundar-plot-engine/SKILL.md) | Preparing a planned book for the engine |

All four docs and the skill are in Portuguese.

```sh
npm run typecheck   # tsc --noEmit
npm run test:unit   # unit, no ports, no model
npm test            # everything; needs ports 4112 and 8288 free
```

License [Apache-2.0](LICENSE).
