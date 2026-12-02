#!/usr/bin/env python3
"""Estimate what one handover saved.

Usage: estimate_savings.py OLD_SESSION.jsonl NEW_SESSION.jsonl

Transcripts live in ~/.claude/projects/<project>/<session-id>.jsonl.

Measured: every main-thread call of the new session (input, cache read, cache write),
the old session's context just before the new one started, and the new session's start.
Estimated: what the same calls would have cost in the old session. Each would have read
the extra context (old context - new start) at 0.1x, or rewritten it at 2x where the
cache had lapsed (cache read under half the call, or over an hour since the last call).
The new session's first call is replaced by a warm 0.1x read of the old context, and the
handover note's own read (0.1x the old context) is subtracted.

Costs are in base-input-token equivalents (input 1x, cache read 0.1x, 1-hour cache write 2x).
Output tokens are left out. The result is an upper-end estimate: it assumes the old session
would have run the same calls and never compacted.
"""
import json
import sys
from datetime import datetime

READ, WRITE = 0.1, 2.0


def calls(path):
    seen, order, prompts = {}, [], 0
    for line in open(path, encoding='utf-8', errors='replace'):
        try:
            d = json.loads(line)
        except ValueError:
            continue
        if d.get('isSidechain'):
            continue
        if d.get('type') == 'user' and not d.get('isMeta') and '"tool_result"' not in line:
            prompts += 1
        if d.get('type') != 'assistant':
            continue
        m = d.get('message') or {}
        u = m.get('usage')
        if not u:
            continue
        mid = m.get('id') or d['uuid']
        if mid not in seen:
            order.append(mid)
        seen[mid] = (u, datetime.fromisoformat(d['timestamp'].replace('Z', '+00:00')))
    return [seen[i] for i in order], prompts


def total(u):
    return u.get('input_tokens', 0) + u.get('cache_read_input_tokens', 0) + u.get('cache_creation_input_tokens', 0)


def cost(u):
    return u.get('input_tokens', 0) + READ * u.get('cache_read_input_tokens', 0) + WRITE * u.get('cache_creation_input_tokens', 0)


def main(old_path, new_path):
    old, _ = calls(old_path)
    new, prompts = calls(new_path)
    start_at = new[0][1]
    before = [c for c in old if c[1] <= start_at]
    context, start = total(before[-1][0]), total(new[0][0])
    gap = context - start

    actual = sum(cost(u) for u, _ in new)
    extra = READ * context - cost(new[0][0]) + new[0][0].get('input_tokens', 0)
    lapses = 0
    for i in range(1, len(new)):
        u, at = new[i]
        lapse = u.get('cache_read_input_tokens', 0) < 0.5 * total(u) or (at - new[i - 1][1]).total_seconds() > 3600
        lapses += lapse
        extra += gap * (WRITE if lapse else READ)
    stay = actual + extra
    saving = extra - READ * context

    print(f'old context {context / 1e3:.0f}K, new start {start / 1e3:.0f}K ({context / start:.1f}x)')
    print(f'new session: {len(new)} calls, {prompts} messages, {lapses} cache lapses')
    print(f'spent {actual / 1e6:.2f}M, staying would have cost ~{stay / 1e6:.2f}M')
    print(f'estimated net saving ~{saving / 1e6:.2f}M ({saving / stay * 100:.0f}%)')


if __name__ == '__main__':
    if len(sys.argv) != 3:
        sys.exit(__doc__)
    main(sys.argv[1], sys.argv[2])
