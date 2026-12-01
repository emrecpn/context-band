# context-band

A small Claude Code mod that tells you when a long session has become expensive, and moves you to a clean one with one press.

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

## Measured example

Two real handovers in a long animation-production session (input side only, in base-input-token equivalents):

| Handover | Context → start | Calls after | Net saving |
|---|---|---|---|
| 1 | 352K → 80K (4.4×) | 93 | 55% |
| 2 | 268K → 80K (3.3×) | 80 | 51% |

"Net saving" compares the same calls run in the old session: each would have read the extra context at 0.1×, or rewritten it at 2× where the cache had lapsed. The note's own read is subtracted. It is shown as a share of what staying would have cost.

## The button

**Handover + new session** asks the model, in a side call that adds nothing to your transcript, to write a handover note (status, decisions, open tasks, files, pitfalls) to `<project>/handover-notes/`. It then asks Claude to open a clean session that starts from the note. Scheduled tasks of the session are listed in the note, recreated in the new session and removed from the old one (covered by tests, not yet tried on a live press).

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
