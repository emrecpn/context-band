import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register } from 'claude-code'

import type { Band } from '../types'

// A clean session's first request: the median of 180 sessions over 10 days, measured 2026-11-30.
// Used only when this session's own first request is not found in its transcript.
const FALLBACK_START = 66_000
const HOUR = 3_600_000
// Price multipliers (base input = 1): cache read 0.1, 1-hour cache write 2.
// Checked 2026-12-01 against a test session's billed cost (two turns, exact to the cent).
const READ = 0.1
const WRITE = 2

const EMPTY: Band = {
  session: '',
  transcript: '',
  startLoad: FALLBACK_START,
  startMeasured: false,
  lastCtx: 0,
  cacheRead: 0,
  cacheWrite: 0,
  input: 0,
  output: 0,
  messages: 0,
  prompts: 0,
  lastAt: 0,
  lapsed: false,
  note: '',
  busy: false,
  pendingMove: null,
}
const band = atom({ plugin: 'context-band', key: 'band' } as const, EMPTY)
const load = async ($: EngineInterface): Promise<Band> => ({ ...EMPTY, ...(await read($, band)) })

// Sums the main thread's responses, deduplicated by message id (each content block is its own
// line repeating the same usage). Subagents' separate files are not counted.
const COUNT = `
import json,sys,re
from datetime import datetime
seen={}
order=[]
last_ts=0
prompts=0
for line in open(sys.argv[1],encoding='utf-8',errors='replace'):
    if '"type":"user"' in line and '"isMeta":true' not in line and '"isSidechain":true' not in line and '"tool_result"' not in line:
        try:
            c=json.loads(line).get('message',{}).get('content')
            t=c if isinstance(c,str) else ' '.join(x.get('text','') for x in c or [] if isinstance(x,dict))
            if re.sub(r'<(system-reminder|command-[a-z]+|local-command-[a-z]+)>.*?</\\1>','',t,flags=re.S).strip(): prompts+=1
        except Exception: pass
        continue
    if '"usage"' not in line or '"assistant"' not in line: continue
    try: d=json.loads(line)
    except Exception: continue
    if d.get('type')!='assistant' or d.get('isSidechain'): continue
    m=d.get('message') or {}
    u=m.get('usage') or {}
    mid=m.get('id') or d.get('uuid')
    if not u: continue
    if mid not in seen: order.append(mid)
    seen[mid]=u
    ts=d.get('timestamp')
    if ts:
        try: last_ts=max(last_ts,int(datetime.fromisoformat(ts.replace('Z','+00:00')).timestamp()*1000))
        except Exception: pass
tot=lambda u:u.get('input_tokens',0)+u.get('cache_read_input_tokens',0)+u.get('cache_creation_input_tokens',0)
s=lambda k:sum(seen[i].get(k,0) for i in order)
first=next((tot(seen[i]) for i in order if tot(seen[i])>0),0)
lastc=tot(seen[order[-1]]) if order else 0
print(json.dumps({'first':first,'last':lastc,'cr':s('cache_read_input_tokens'),'cw':s('cache_creation_input_tokens'),'inp':s('input_tokens'),'out':s('output_tokens'),'n':len(order),'p':prompts,'ts':last_ts}))
`

const home = async ($: EngineInterface) => (await $.env.get('HOME')) ?? ''
const claudeDir = async ($: EngineInterface) => (await $.env.get('CLAUDE_CONFIG_DIR')) ?? `${await home($)}/.claude`

async function findTranscript($: EngineInterface, session: string): Promise<string> {
  const projects = `${await claudeDir($)}/projects`
  const exists = (f: string) => $.fs.exists(f).catch(() => false)
  const root = await $.session.root().catch(() => '')
  const named = `${projects}/${root.replace(/[^a-zA-Z0-9]/g, '-')}/${session}.jsonl`
  if (root !== '' && (await exists(named))) return named
  for (const dir of (await $.fs.list(projects).catch(() => [])).filter(d => d.kind === 'dir')) {
    const f = `${projects}/${dir.name}/${session}.jsonl`
    if (await exists(f)) return f
  }
  return ''
}

// Counts the transcript and updates the band. No model call, no tokens.
async function refresh($: EngineInterface) {
  const session = await $.session.id()
  const b = await load($)
  const kept = b.session === session && b.transcript !== '' && (await $.fs.exists(b.transcript).catch(() => false))
  const transcript = kept ? b.transcript : await findTranscript($, session)
  const fresh = b.session === session ? b : { ...EMPTY, session }
  if (transcript === '') {
    await update($, band, () => ({ ...fresh, session }))
    return
  }
  const run = await $.process.run(['python3', '-I', '-c', COUNT, transcript]).catch(() => undefined)
  if (run === undefined || run.exitCode !== 0) return
  const c = JSON.parse(run.stdout) as { first: number; last: number; cr: number; cw: number; inp: number; out: number; n: number; p: number; ts: number }
  const now = await $.clock.now()
  await update($, band, x => {
    const base = x.session === session ? { ...EMPTY, ...x } : { ...EMPTY, session }
    return {
      ...base,
      session,
      transcript,
      startLoad: c.first > 0 ? c.first : FALLBACK_START,
      startMeasured: c.first > 0,
      lastCtx: c.last,
      cacheRead: c.cr,
      cacheWrite: c.cw,
      input: c.inp,
      output: c.out,
      messages: c.n,
      prompts: c.p,
      lastAt: c.ts,
      lapsed: c.ts > 0 && now - c.ts > HOUR,
    }
  })
}

const fmt = (n: number) =>
  n >= 1e9 ? `${(n / 1e9).toFixed(2)}B` : n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : n >= 1e3 ? `${Math.round(n / 1e3)}K` : `${n}`

// How many turns a switch takes to pay for itself: the note reads the context once (C·0.1), the new
// session writes its start once (S·2), and every later turn saves (C−S)·0.1.
const breakEven = (c: number, s: number) => (c > s ? Math.ceil((READ * c + WRITE * s) / (READ * (c - s))) : Infinity)

const HANDOVER = `We are handing this session over to a new, clean session. You have no tools; answer right away without long thinking.
The first line must be exactly: "TITLE: <at most 50 characters, the new session's name, starting with the topic name>".
Then a Markdown handover note with these headings:
## Status
## Decisions made
## Open tasks (next step first)
## Relevant files (full paths)
## Watch out (pitfalls, the user's preferences)
Write only what was verified in this session; mark anything uncertain as "unverified". At most 60 lines. Write the note in the language this conversation is held in.`

const stamp = (ms: number) => {
  const d = new Date(ms)
  const p = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}`
}
type Surface = Parameters<EngineInterface['ui']['copy']>[0]['surface']

// Pressing the button is the approval: no question. Claude Desktop refuses start_session from a plugin's
// own code ("Have Claude make the call"), so the mod writes the note and sends Claude the request to open
// the session. The new session is a side session of this one, so it sits under it in the sidebar; its
// first turn wakes this session once, later turns the person drives do not.
const SESSION_ID = /local_[0-9a-f-]{36}/g

// The sessions this one has started, by id: an opened session is one that was not there before the press.
async function linkedIds($: EngineInterface): Promise<string[] | undefined> {
  const r = await $.mcp.call('ccd_session_mgmt', 'list_sessions', { linked: true, limit: 100 }).catch(() => undefined)
  if (r === undefined || r.isError) return undefined
  return [...new Set(r.content.map(c => ('text' in c ? c.text : '')).join('\n').match(SESSION_ID) ?? [])]
}

// A side session's every turn wakes the session that started it (scheduled turns too), so the new session
// leaves this one's tree. The old session puts it on screen; the new one detaches and pins itself at the end
// of its first turn (late enough for moveCrons below to still see it among the linked sessions).
const NO_DETACH = 'After start_session returns, call open_session_in with its session_id and target "focus" so the user lands on the new session. Do not detach it, move it or change any pin yourself: the new session does that.'
const SELF_DETACH = ' As the very last step of this first turn, right before your final reply, call detach_session with "self" and then set_pinned with "self" and true: a side session wakes the session that opened it on every turn, and the pin keeps this one at the top of the sidebar.'

async function handover($: EngineInterface, surface: Surface) {
  await update($, band, x => ({ ...EMPTY, ...x, busy: true, note: 'Writing the handover note…' }))
  try {
    // Scheduled tasks move with the content: the exact list goes into the note, the new session recreates
    // them, and once it is open they are deleted here (turn.complete). No model call.
    const listed = await $.tool.call({ tool: 'CronList' }).catch(() => undefined)
    const jobs = listed && listed.deny === undefined && !listed.isError ? (listed.result?.jobs ?? []) : []
    const cronSection =
      jobs.length === 0
        ? ''
        : `\n## Moved scheduled tasks\nThe old session had ${jobs.length}; they are deleted there once the new session is open. Recreate each one exactly with CronCreate (cron, prompt, recurring):\n\n\`\`\`json\n${JSON.stringify(
            jobs.map(j => ({ cron: j.cron, recurring: j.recurring ?? true, prompt: j.prompt, when: j.humanSchedule })),
            null,
            2,
          )}\n\`\`\`\n`
    const cronAsk = (n: number) =>
      n > 0 ? ` First recreate the ${n} tasks in its "Moved scheduled tasks" section exactly with CronCreate; do not set up scheduled tasks mentioned elsewhere in the note.` : ''
    const cwd = await $.session.cwd()
    const time = stamp(await $.clock.now())
    const known = await linkedIds($)
    const remember = async () => {
      if (jobs.length > 0 && known !== undefined) await update($, band, x => ({ ...x, pendingMove: { known, ids: jobs.map(j => j.id) } }))
    }

    const r = await $.model.fork({ prompt: HANDOVER })
    if (!r.isAnswered && r.reason === 'nothing-to-fork') {
      // No turn has run since the mod loaded (a restart or /reload-plugins), so there is nothing to fork:
      // one message asks Claude to write the note and open the session. Pressing the button is the approval.
      const path = `${cwd}/handover-notes/${time}-handover.md`
      const starter = `Read the handover note and continue from it: \`${path}\`.${cronAsk(jobs.length)} Summarize the note briefly, then start on the first item under "Open tasks".${SELF_DETACH}`
      const ask = `Write a handover note for a clean session to \`${path}\`. First line "# <title: at most 50 characters, starting with the topic name>", then "Previous session: ${await $.session.id()}", then these headings: Status; Decisions made; Open tasks (next step first); Relevant files (full paths); Watch out (pitfalls, the user's preferences). Only what was verified in this session, uncertain things marked "unverified", at most 60 lines, in this conversation's language.${cronSection === '' ? '' : ` Append this section verbatim at the end:\n${cronSection}\n`} Then open a clean session with it: start_session (initiation "user_asked", context "fresh", use_worktree false, title = the note's title, prompt: "${starter.replace(/"/g, "'")}"). ${NO_DETACH} Do nothing else; answer briefly.`
      await remember()
      const sent = await $.prompt.submit({ text: ask }).then(() => true).catch(() => false)
      await update($, band, x => ({ ...x, note: sent ? `Nothing to fork yet: asked Claude to write ${path} and open the new session (1 turn)` : 'Nothing to fork yet, and the request could not be sent' }))
      return
    }
    if (!r.isAnswered) {
      await update($, band, x => ({ ...x, note: `Could not write the note: ${r.reason}` }))
      return
    }
    const lines = r.text.trim().split('\n')
    const head = lines[0]?.match(/^TITLE:\s*(.+)$/)
    const title = (head?.[1] ?? 'Continue').trim().slice(0, 60)
    const body = head ? lines.slice(1).join('\n').trim() : r.text.trim()
    const slug = title.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-+|-+$/g, '').slice(0, 40)
    const path = `${cwd}/handover-notes/${time}-${slug || 'handover'}.md`
    await $.fs.write(path, `# ${title}\n\nPrevious session: ${await $.session.id()}\n\n${body}\n${cronSection}`)

    const starter = `Read the handover note and continue from it: \`${path}\`.${cronAsk(jobs.length)} Summarize the note briefly, then start on the first item under "Open tasks".${SELF_DETACH}`
    // Kept on the clipboard as a fallback. The desktop surface can refuse the copy (seen 2026-12-01): then macOS pbcopy.
    const viaUi = await $.ui.copy({ text: starter, surface }).catch(() => ({ isCopied: false as const }))
    const copied = viaUi.isCopied
      ? viaUi
      : { isCopied: (await $.process.run(['pbcopy'], { stdin: starter }).catch(() => undefined))?.exitCode === 0 }
    const ask = `Handover note ready: \`${path}\`. Open a clean session with it: start_session (initiation "user_asked", context "fresh", use_worktree false, title "${title}", prompt: "${starter.replace(/"/g, "'")}"). ${NO_DETACH} Do nothing else; answer briefly.`
    await remember()
    const sent = await $.prompt.submit({ text: ask }).then(() => true).catch(() => false)
    const draft = sent ? undefined : await $.prompt.read()
    const filled = draft !== undefined && draft.text.trim() === '' ? (await $.prompt.fill({ text: ask })).isFilled : false
    await update($, band, x => ({
      ...x,
      note: `Note: ${path} (note call: read ${fmt(r.usage.cache_read_input_tokens)}, wrote ${fmt(r.usage.cache_creation_input_tokens)}) · ${sent ? 'request sent: Claude is opening the new session' : filled ? 'request is in the prompt box (Enter = 1 turn)' : 'request could not be sent'}${copied.isCopied ? ' · starter prompt on the clipboard as a fallback' : ''}`,
    }))
    $.ui.toast(sent ? `Handover note written. Opening: ${title}` : `Handover note written: ${path}`)
  } finally {
    await update($, band, x => ({ ...x, busy: false }))
  }
}

// After the opening turn: if a new session appeared under this one, delete the moved scheduled tasks here.
async function moveCrons($: EngineInterface) {
  const pending = (await load($)).pendingMove
  if (pending === null) return
  const now = await linkedIds($)
  if (now === undefined || !now.some(id => !pending.known.includes(id))) {
    // Not opened yet (a Start card waits for the user): kept, and checked again after the next turn.
    await update($, band, x => ({ ...x, note: `${x.note.split(' · new session not seen')[0]} · new session not seen yet: ${pending.ids.length} scheduled tasks kept here until it is` }))
    return
  }
  await update($, band, x => ({ ...x, pendingMove: null }))
  let deleted = 0
  for (const id of pending.ids) {
    const r = await $.tool.call({ tool: 'CronDelete', id }).catch(() => undefined)
    if (r && r.deny === undefined && !r.isError) deleted += 1
  }
  await update($, band, x => ({ ...x, note: `${x.note} · ${deleted}/${pending.ids.length} scheduled tasks moved to the new session and deleted here` }))
}

type Tone = 'ok' | 'warn' | 'bad'

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
const FONT = "-apple-system, BlinkMacSystemFont, 'Segoe UI', system-ui, sans-serif"
// Light and dark: the page answers prefers-color-scheme, as the desktop's own theme does.
const STYLE = `.l{fill:#87867f;font:600 10px ${FONT};letter-spacing:.06em}.v{fill:#1f1e1d;font:600 18px ${FONT}}.s{fill:#87867f;font:12px ${FONT}}.m{fill:#87867f;font:10px ${FONT}}.t{fill:#1f1e1d;fill-opacity:.08}.k{stroke:#1f1e1d;stroke-opacity:.25}.d{stroke:#1f1e1d;stroke-opacity:.12}.ok{fill:#2e7d32}.warn{fill:#a86400}.bad{fill:#c62828}@media (prefers-color-scheme:dark){.v{fill:#ecebe6}.t{fill:#fff;fill-opacity:.1}.k{stroke:#fff;stroke-opacity:.3}.d{stroke:#fff;stroke-opacity:.14}.ok{fill:#6abf69}.warn{fill:#e3a03d}.bad{fill:#ef6a5a}}`

// The band as one drawing for the desktop: context, a gauge of context over start load with 1×–3× marks,
// and the cache totals. Proportional text in separate elements wrapped into columns there.
function bandSvg(ctx: number, start: number, ratio: number, tone: Tone, advice: string, read: number, write: number, width = 640): string {
  const h = 64
  const gx = 130
  const gw = 300
  const max = 4
  const fill = Math.max(2, Math.min(1, ratio / max) * gw)
  let body = ''
  body += `<text class="l" x="0" y="18">CONTEXT</text><text class="v" x="0" y="42">${esc(fmt(ctx))}</text>`
  body += `<text class="s" x="0" y="58">start ${esc(fmt(start))}</text>`
  body += `<rect class="t" x="${gx}" y="22" width="${gw}" height="10" rx="5"/>`
  body += `<rect class="${tone}" x="${gx}" y="22" width="${fill}" height="10" rx="5"/>`
  for (const k of [1, 2, 3]) {
    const x = gx + (k / max) * gw
    body += `<line class="k" x1="${x}" y1="19" x2="${x}" y2="35"/><text class="m" x="${x - 5}" y="14">${k}×</text>`
  }
  body += `<text class="s ${tone}" x="${gx}" y="54">${esc(advice)}</text>`
  const rx = gx + gw + 30
  body += `<line class="d" x1="${rx - 15}" y1="8" x2="${rx - 15}" y2="${h - 6}"/>`
  body += `<text class="l" x="${rx}" y="18">CACHE READ</text><text class="v" x="${rx}" y="42">${esc(fmt(read))}</text>`
  body += `<text class="l" x="${rx + 100}" y="18">CACHE WRITE</text><text class="v" x="${rx + 100}" y="42">${esc(fmt(write))}</text>`
  body += `<text class="s" x="${rx}" y="58">main thread, whole session</text>`
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${h}" viewBox="0 0 ${width} ${h}"><style>${STYLE}</style>${body}</svg>`
}

export const register: Register = on => {
  let stopTimer: (() => void) | undefined

  on('session.start', async ($, e, next) => {
    // Not awaited: counting a large transcript can take a few seconds.
    void refresh($).catch(() => undefined)
    stopTimer?.()
    // Checks once a minute so the cache warning appears an hour after the last reply by itself (no model call).
    stopTimer = $.clock.every(60_000, () => {
      void (async () => {
        const b = await load($)
        const lapsed = b.lastAt > 0 && (await $.clock.now()) - b.lastAt > HOUR
        if (lapsed !== b.lapsed) await update($, band, x => ({ ...x, lapsed }))
      })().catch(() => undefined)
    })
    return next(e)
  }).catch(($, e, next) => next(e))

  // /clear, /resume and /branch change the session id without a session.start.
  on('command.run', { command: ['clear', 'resume', 'branch'] }, async ($, e, next) => {
    const result = await next(e)
    void refresh($).catch(() => undefined)
    return result
  }).catch(($, e, next) => next(e))

  on('turn.complete', async ($, e, next) => {
    if (e.agentId === undefined) void refresh($).catch(() => undefined)
    if (e.agentId === undefined) void moveCrons($).catch(() => undefined)
    return next(e)
  }).catch(($, e, next) => next(e))

  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    if (e.props.hasSurvey) return next(e)
    const below = await next(e).catch(() => undefined)
    const b = await load($)
    const usage = await $.session.usage().catch(() => undefined)
    const ctx = usage?.context.tokens ?? b.lastCtx
    const { Box, Text, Button } = $.ui.resolve(e)
    const width = e.surface === 'terminal' ? e.props.bodyColumns : undefined

    const ratio = ctx > 0 ? ctx / b.startLoad : 0
    const n = breakEven(ctx, b.startLoad)
    const r = ratio.toFixed(1)
    // n counts model calls; one message of the user's makes several (tool calls), so it is shown in
    // messages at this session's own calls-per-message rate.
    // Past 20 messages the number says nothing more than "keep going", so it is left out.
    const perMsg = b.prompts > 0 && b.messages > b.prompts ? b.messages / b.prompts : 1
    const msgs = Math.max(1, Math.ceil(n / perMsg))
    const left = Number.isFinite(n) && msgs <= 20 ? ` · pays off if ${msgs}+ more message${msgs === 1 ? '' : 's'}` : ''
    // The tone follows the messages, not the ratio: with many calls per message even 2× pays off quickly.
    const advice =
      Number.isFinite(n) && msgs <= 2
        ? { text: `Switch soon ${r}×${left}`, tone: 'bad' as const, color: 'error' as const }
        : Number.isFinite(n) && msgs <= 5
          ? { text: `Borderline ${r}×${left}`, tone: 'warn' as const, color: 'warning' as const }
          : { text: `Keep going ${r}×${left}`, tone: 'ok' as const, color: 'success' as const }
    const startLabel = `${fmt(b.startLoad)}${b.startMeasured ? '' : ' (avg)'}`

    let summary = (
      <Box flexDirection="column" flexGrow={1} flexShrink={1}>
        <Text>
          Context {fmt(ctx)} · start {startLabel} · main thread cache read {fmt(b.cacheRead)}, write {fmt(b.cacheWrite)}
        </Text>
        {ctx > 0 && <Text color={advice.color}>{advice.text}</Text>}
      </Box>
    )
    if (e.surface === 'desktop' && ctx > 0) {
      const { Svg } = $.ui.resolve(e)
      summary = (
        <Box flexGrow={1} flexShrink={1}>
          <Svg
            source={bandSvg(ctx, b.startLoad, ratio, advice.tone, advice.text, b.cacheRead, b.cacheWrite)}
            alt={`Context ${fmt(ctx)}, start ${startLabel}, ${advice.text}, cache read ${fmt(b.cacheRead)}, write ${fmt(b.cacheWrite)}`}
          />
        </Box>
      )
    }

    const mine = (
      <Box flexDirection="column" width={width}>
        <Box flexDirection="row" alignItems="center" gap={2}>
          {summary}
          <Button
            key="devir"
            variant="secondary"
            label={b.busy ? 'Writing…' : 'Handover + new session'}
            onPress={() => (b.busy ? undefined : handover($, e.surface))}
          />
        </Box>
        {b.lapsed && (
          <Text color="warning">
            ⚠ Over an hour since the last reply: the cache may have expired, so the next message rewrites ~{fmt(ctx)} tokens (about 20× the cost of reading them).
          </Text>
        )}
        {b.note.split(' · ').filter(Boolean).map((line, i) => (
          <Text key={`note-${i}`} dimColor>
            {line}
          </Text>
        ))}
      </Box>
    )
    return below ? (
      <Box flexDirection="column">
        {mine}
        {below}
      </Box>
    ) : (
      mine
    )
  }).catch(($, e, next) => next(e))
}
