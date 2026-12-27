#!/usr/bin/env bash
# SessionStart + PreCompact hook — bash.
# Reads .synthra-graph/mcp_port, calls GET /prime, prints the primer to stdout.
# Always exits 0; any failure leaves Claude with the prompt it would have had
# without Synthra.

set +e

# Claude Code runs hooks in the session's current folder, which moves when
# Claude cd's into a subfolder. CLAUDE_PROJECT_DIR is the project root.
ROOT="${CLAUDE_PROJECT_DIR:-$PWD}"
PORT_FILE="$ROOT/.synthra-graph/mcp_port"
if [ ! -f "$PORT_FILE" ]; then exit 0; fi
PORT=$(cat "$PORT_FILE" 2>/dev/null | tr -d '[:space:]')
if [ -z "$PORT" ]; then exit 0; fi
# mcp_port is a plain text file a cloned repo can ship: only a port number may
# reach the URL, or "8081@evil.com" would send this hook's data to evil.com.
case "$PORT" in *[!0-9]*) exit 0 ;; esac
if [ "${#PORT}" -gt 5 ] || [ "$PORT" -lt 1 ] || [ "$PORT" -gt 65535 ]; then exit 0; fi

# Parse the primer with jq, not sed. Primer text legitimately contains quotes, so a
# negated-class capture ([^"]*) would truncate it at the first inner quote, while the
# old greedy capture (.*") over-ran into the trailing "port" field and injected junk.
# jq -r also decodes JSON escapes, so we print with %s (not %b). No jq → no primer.
if ! command -v jq >/dev/null 2>&1; then exit 0; fi

# "startup" is a new chat, "resume" and "compact" go on with an old one. The
# doctor uses it to see whether a new chat reached Synthra's tools (v0.55).
QUERY=""
if [ ! -t 0 ]; then
  SOURCE=$(jq -r '.source // empty' 2>/dev/null)
  case "$SOURCE" in
    "" | *[!a-z]*) ;;
    *) QUERY="?source=$SOURCE" ;;
  esac
fi

PRIMER=$(curl -sS --max-time 3 "http://127.0.0.1:$PORT/prime$QUERY" 2>/dev/null \
  | jq -r '.primer // empty' 2>/dev/null \
  | head -c 9500)

if [ -n "$PRIMER" ]; then
  printf '%s\n' "$PRIMER"
fi
exit 0
