# context-band

A small Claude Code mod that tells you when a long session has become expensive, and moves you to a clean one with one press.

A 15-second look: [promo/context-band-promo.mp4](promo/context-band-promo.mp4) (drawn in code, source in `promo/promo.html`).

## Why

Every model call re-reads the whole conversation. Late in a long session that is 300K+ tokens per call, and one message of yours usually makes many calls (each tool use is one). Reading from the cache is cheap (0.1× the input price), but it adds up fast, and if you step away for over an hour the cache expires and the next call rewrites all of it at 2×.

A fresh session starts at roughly 60–80K tokens. Moving to one with a good handover note is usually the single biggest saving you can make.

## What it shows

A band above the prompt box:

- **CONTEXT**: what the next call will read, and the session's own start load.
- A bar from 1× to 3× of that start load.
- One line of advice, e.g. `Switch soon 3.4× · pays off if 2+ more messages`. Its color follows the messages: red at 2 or fewer, amber up to 5, green above.
- **CACHE READ / WRITE**: totals for the main thread of this session.
- A warning when the last reply is over an hour old (the cache has likely expired).

On the desktop app it is drawn as a small chart; in the terminal it is plain text.

## When does switching pay off?

With context `C`, a fresh start `S`, cache read 0.1× and the 1-hour cache write 2×:

- the handover note reads the context once: `0.1·C`
- the new session writes its start once: `2·S`
- every later call saves `0.1·(C − S)`

So switching pays off after `(0.1·C + 2·S) / (0.1·(C − S))` calls. With `x = C/S` that is `(x + 20) / (x − 1)`:

| Context / start | Calls to pay off |
|---|---|
| 2× | 22 |
| 3× | 12 |
| 4× | 8 |
| 5× | 7 |

These are **model calls**, not messages. The band converts them to messages with the session's own calls-per-message rate. In the two sessions measured below one message averaged 15–20 calls, so from 2× on, switching usually pays off within a message or two.

Output tokens are left out of this estimate.

## Measured savings

Eight real handovers over two days (Dec 1–2, 2026), across a few long media-production projects. Each new session started at about 80K tokens.

| Old context → start | Calls after | Spent | Staying (estimated) | Net saving (estimated) |
|---|---|---|---|---|
| 352K (4.4×) | 93 | 2.40M | 5.37M | 2.94M (55%) |
| 268K (3.3×) | 121 | 3.75M | 7.02M | 3.25M (46%) |
| 305K (3.8×) | 500 | 13.98M | 26.02M | 12.01M (46%) |
| 362K (4.5×) | 83 | 1.92M | 5.26M | 3.30M (63%) |
| 223K (2.8×) | 56 | 1.07M | 2.08M | 0.98M (47%) |
| 170K (2.1×) | 92 | 2.10M | 3.20M | 1.08M (34%) |
| 318K (4.0×) | 63 | 1.33M | 3.21M | 1.85M (58%) |
| 265K (3.3×) | 32 | 0.76M | 1.28M | 0.50M (39%) |
| **Total** | **1,040** | **27.3M** | **53.4M** | **~25.9M (48%)** |

Figures are base-input-token equivalents: input 1×, cache read 0.1×, 1-hour cache write 2×.

**What is measured and what is estimated.** "Spent" is measured: every call's usage, taken from the transcripts. "Staying" is an estimate. It runs the same calls in the old session, each reading the extra context at 0.1×, or rewriting it at 2× where the cache had lapsed. The cost of the handover note is subtracted from the saving.

Read the saving as an upper-end figure. In the old session the work might have gone differently, and compacting would have lowered its cost. Output tokens are left out.

One thing the numbers showed: when a handover note was written but the work stayed in the old session, nothing was saved. In one project that happened twice, for 361 calls at an average context of 227K.

To check your own handovers:

```bash
python3 tools/estimate_savings.py ~/.claude/projects/<project>/<old-id>.jsonl ~/.claude/projects/<project>/<new-id>.jsonl
```

## The button

**Handover + new session** asks the model, in a side call that adds nothing to your transcript, to write a handover note (status, decisions, open tasks, files, pitfalls) to `<project>/handover-notes/`. It then asks Claude to open a clean session that starts from the note. Scheduled tasks of the session are listed in the note, recreated in the new session and removed from the old one (covered by tests, not yet tried on a live press).

The old session puts the new one on screen. At the end of its first turn the new session detaches itself from the old one and pins itself to the top of the sidebar. This matters: a side session wakes the session that started it every time it ends a turn, scheduled turns included, so a nested chain of handovers would re-read every old context on each tick.

Pressing the button is the approval; it asks no question. On the desktop app, a session started by another session may get a **Start** card instead of opening by itself: the app only starts sessions on the user's own words there.

## Install

```bash
claude plugin marketplace add emrecpn/context-band
```

```bash
claude plugin install context-band@context-band
```

Open sessions pick it up after `/reload-plugins` or a restart. Unit tests pass on Claude Code 2.1.312; I use it in the desktop app. It needs `python3` on the PATH to count the transcript.

## Costs nothing to run

The band reads your local transcript with a short Python script. It makes no model call and uses no tokens. Only the button makes one call, for the note.

## License

MIT
