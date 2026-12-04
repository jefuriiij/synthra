# Stop hook — Windows PowerShell.
# Reads Claude's transcript JSONL from $hookInput.transcript_path, sums
# usage.* token counts across all assistant turns since the last offset, and
# POSTs the totals to /log. Since v0.20 the same pass also collects Task/Agent
# tool_use events (subagent delegations) so the dashboard can compute the
# Dispatcher follow-rate. Uses a per-transcript .stopoffset file to avoid
# double-counting on session resume. Since v0.33 it ends by asking /nudge
# whether Claude should save what it learned before it stops.

$ErrorActionPreference = "SilentlyContinue"

# Claude Code talks to hooks in UTF-8. PowerShell 5.1 uses the console code
# page instead, which turned every accent and arrow into junk (v0.49).
try {
    [Console]::InputEncoding = New-Object System.Text.UTF8Encoding($false)
    [Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)
} catch {}

$raw = [Console]::In.ReadToEnd()
if (-not $raw) { exit 0 }
try { $hookInput = $raw | ConvertFrom-Json -ErrorAction Stop } catch { exit 0 }

$transcript = $hookInput.transcript_path
if (-not $transcript -or -not (Test-Path -LiteralPath $transcript)) { exit 0 }

# Claude Code runs hooks in the session's current folder, which moves when
# Claude cd's into a subfolder. CLAUDE_PROJECT_DIR is the project root.
# Not $PWD for the fallback: PowerShell 5.1 can't enter a folder with [ or ] in
# its name and leaves $PWD at its own folder (v0.49).
$root = if ($env:CLAUDE_PROJECT_DIR) { $env:CLAUDE_PROJECT_DIR } else { [IO.Directory]::GetCurrentDirectory() }
$portFile = Join-Path $root ".synthra-graph\mcp_port"
if (-not (Test-Path -LiteralPath $portFile)) { exit 0 }
$port = (Get-Content -LiteralPath $portFile -Raw).Trim()
if (-not $port) { exit 0 }
# mcp_port is a plain text file a cloned repo can ship: only a port number may
# reach the URL, or "8081@evil.com" would send this hook's data to evil.com.
if ($port -notmatch '^\d{1,5}$') { exit 0 }
$port = [int]$port
if ($port -lt 1 -or $port -gt 65535) { exit 0 }
if (([Uri]"http://127.0.0.1:$port/").Host -ne '127.0.0.1') { exit 0 }

$offsetFile = "$transcript.stopoffset"
# Where line $startOffset ends in the file, and the last reply counted before
# it: "<lines> <bytes> <reply id>" (v0.52). Reading the whole transcript to
# skip to the new lines took 3.1 s and 1.6 GB on a 674 MB transcript, after
# every reply. .stopoffset keeps its plain line count, which `syn recount`
# writes and older Synthra reads.
$markFile = "$transcript.stopbyte"
$startOffset = 0
if (Test-Path -LiteralPath $offsetFile) {
    $val = (Get-Content -LiteralPath $offsetFile -Raw).Trim()
    if ($val -match '^\d+$') { $startOffset = [int]$val }
}

$sessionId = [IO.Path]::GetFileNameWithoutExtension($transcript)

try {
    # ReadWrite + Delete share: Claude Code keeps writing the file meanwhile.
    $fs = New-Object IO.FileStream($transcript, [IO.FileMode]::Open, [IO.FileAccess]::Read, [IO.FileShare]'ReadWrite, Delete')
} catch { exit 0 }
$size = $fs.Length
$NL = [byte]10
$utf8 = New-Object System.Text.UTF8Encoding($false)

# Where to start: the mark, when it is for this line count and still sits at
# the end of a line (Claude Code can trim a transcript, which moves lines).
$start = -1L
$prevId = ""
if (Test-Path -LiteralPath $markFile) {
    $mark = ([string](Get-Content -LiteralPath $markFile -Raw)).Trim() -split ' '
    if ($mark.Count -ge 2 -and $mark[0] -match '^\d+$' -and $mark[1] -match '^\d+$' -and [long]$mark[0] -eq $startOffset) {
        $b = [long]$mark[1]
        $fits = $b -le $size
        if ($fits -and $b -gt 0) {
            [void]$fs.Seek($b - 1, [IO.SeekOrigin]::Begin)
            $fits = ($fs.ReadByte() -eq 10)
        }
        if ($fits) {
            $start = $b
            if ($mark.Count -ge 3) { $prevId = $mark[2] }
        }
    }
}
$lineNum = $startOffset
if ($start -lt 0) {
    # No mark that fits (an older Synthra, `syn recount`, a trimmed file):
    # find where line $startOffset ends by counting newlines a chunk at a
    # time, with a native search, never the whole file in memory.
    $start = 0L; $prevLine = 0L; $count = 0; $pos = 0L
    $buf = New-Object byte[] (4MB)
    [void]$fs.Seek(0, [IO.SeekOrigin]::Begin)
    while ($count -lt $startOffset) {
        $n = $fs.Read($buf, 0, $buf.Length)
        if ($n -le 0) { break }
        $i = 0
        while ($count -lt $startOffset -and $i -lt $n) {
            $j = [Array]::IndexOf($buf, $NL, $i, $n - $i)
            if ($j -lt 0) { break }
            $count++
            $prevLine = $start
            $start = $pos + $j + 1
            $i = $j + 1
        }
        $pos += $n
    }
    $lineNum = $count
    # The reply the last Stop ended on may go on in this window.
    $len = $start - $prevLine
    if ($count -gt 0 -and $len -gt 0 -and $len -le 16MB) {
        $one = New-Object byte[] $len
        [void]$fs.Seek($prevLine, [IO.SeekOrigin]::Begin)
        $got = $fs.Read($one, 0, $len)
        try { $prevId = [string]($utf8.GetString($one, 0, $got) | ConvertFrom-Json -ErrorAction Stop).message.id } catch {}
    }
}

# The new lines: from $start to the last full line. A last line with no
# newline yet is one Claude Code is still writing; it waits for the next Stop.
$newLines = New-Object System.Collections.Generic.List[string]
$cursor = $start
$chunk = 8MB
while ($cursor -lt $size) {
    $want = [int][Math]::Min([long]$chunk, $size - $cursor)
    $buf = New-Object byte[] $want
    [void]$fs.Seek($cursor, [IO.SeekOrigin]::Begin)
    $n = 0
    while ($n -lt $want) {
        $r = $fs.Read($buf, $n, $want - $n)
        if ($r -le 0) { break }
        $n += $r
    }
    if ($n -le 0) { break }
    $last = [Array]::LastIndexOf($buf, $NL, $n - 1, $n)
    if ($last -lt 0) {
        # One line longer than the chunk: read it in a bigger one.
        if ($cursor + $n -ge $size -or $chunk -ge 1GB) { break }
        $chunk = $chunk * 4
        continue
    }
    foreach ($l in $utf8.GetString($buf, 0, $last + 1).Split([char]10)) { $newLines.Add($l.TrimEnd([char]13)) }
    # Split leaves one empty string after the last newline.
    $newLines.RemoveAt($newLines.Count - 1)
    $cursor += $last + 1
}
$fs.Dispose()
$doneBytes = $cursor

function Save-Mark($lines, $bytes, $id) {
    Set-Content -LiteralPath $offsetFile -Value $lines -Encoding ASCII
    $tail = if ($id -match '^[A-Za-z0-9_-]{1,200}$') { " $id" } else { "" }
    Set-Content -LiteralPath $markFile -Value "$lines $bytes$tail" -Encoding ASCII
}

$inT = 0; $outT = 0; $cc = 0; $cr = 0; $c1h = 0; $model = ""
$delegations = New-Object System.Collections.ArrayList
$toolCalls = 0
$readCalls = 0
# Claude Code writes one reply on several lines, one per thinking, text or
# tool block, and every line repeats the reply's whole usage. Adding up every
# line counted a reply two to three times (measured: 2.46x); count each
# message id once (v0.50).
$seenReplies = @{}
if ($prevId) { $seenReplies["$prevId"] = $true }
$lastReplyId = $prevId
foreach ($line in $newLines) {
    $lineNum++
    if (-not $line) { continue }
    try { $e = $line | ConvertFrom-Json -ErrorAction Stop } catch { continue }

    # Subagent delegations: assistant content blocks calling Task/Agent.
    foreach ($blk in @($e.message.content)) {
        if (-not $blk -or $blk.type -ne "tool_use") { continue }
        $toolCalls++
        if ($blk.name -eq "Read") { $readCalls++ }
        if ($blk.name -ne "Task" -and $blk.name -ne "Agent") { continue }
        $ts = $e.timestamp
        if ($ts -is [DateTime]) { $ts = $ts.ToUniversalTime().ToString("yyyy-MM-ddTHH:mm:ss.fffZ") }
        if (-not $ts) { $ts = (Get-Date).ToUniversalTime().ToString("yyyy-MM-ddTHH:mm:ss.fffZ") }
        [void]$delegations.Add(@{
            ts          = "$ts"
            agent       = $blk.input.subagent_type
            model       = $blk.input.model
            description = $blk.input.description
            session_id  = $sessionId
        })
    }

    $usage = $e.message.usage
    if (-not $usage) { continue }
    $replyId = $e.message.id
    if ($replyId) {
        $lastReplyId = "$replyId"
        if ($seenReplies.ContainsKey("$replyId")) { continue }
        $seenReplies["$replyId"] = $true
    }
    $inT  += [int]($usage.input_tokens               | ForEach-Object { if ($_) { $_ } else { 0 } })
    $outT += [int]($usage.output_tokens              | ForEach-Object { if ($_) { $_ } else { 0 } })
    $cc   += [int]($usage.cache_creation_input_tokens | ForEach-Object { if ($_) { $_ } else { 0 } })
    $cr   += [int]($usage.cache_read_input_tokens     | ForEach-Object { if ($_) { $_ } else { 0 } })
    # The part of the cache writes kept for 1 hour, which costs 2x input, not 1.25x (v0.44).
    $c1h  += [int]($usage.cache_creation.ephemeral_1h_input_tokens | ForEach-Object { if ($_) { $_ } else { 0 } })
    if ($e.message.model) { $model = $e.message.model }
}

# Only full lines were read (a line still being written waits), so every line
# read is done with.
$done = $lineNum

if ($inT -eq 0 -and $outT -eq 0 -and $delegations.Count -eq 0) {
    Save-Mark $done $doneBytes $lastReplyId
    exit 0
}

$payloadMap = @{
    input_tokens                = $inT
    output_tokens               = $outT
    cache_creation_input_tokens = $cc
    cache_read_input_tokens     = $cr
    cache_creation_1h_input_tokens = $c1h
    model                       = $model
    description                 = "synthra-stop-hook"
    project                     = $root
    # So the server can count this session's subagent transcripts too (v0.46).
    transcript_path             = $transcript
    read_calls                  = $readCalls
}
if ($delegations.Count -gt 0) { $payloadMap.delegations = $delegations }
$payload = $payloadMap | ConvertTo-Json -Compress -Depth 5

# The offset moves on only when the server took the turns, so usage made while
# Synthra was down is sent the next time instead of being lost (v0.49).
try {
    Invoke-RestMethod -Uri "http://127.0.0.1:$port/log" -Method POST `
        -Body $payload -ContentType "application/json; charset=utf-8" -TimeoutSec 3 | Out-Null
    Save-Mark $done $doneBytes $lastReplyId
} catch {
    # silent
}

# Refresh CONTEXT.md from the branch-scoped store.
$ctxPayload = @{ transcript_path = $transcript } | ConvertTo-Json -Compress
try {
    Invoke-RestMethod -Uri "http://127.0.0.1:$port/context-update" -Method POST `
        -Body $ctxPayload -ContentType "application/json; charset=utf-8" -TimeoutSec 3 | Out-Null
} catch {
    # silent
}

# Memory and skill nudges (v0.33): every N replies without a change to
# MEMORY.md/USER.md, or N tool calls without a skill saved, the server answers
# with a reason, and this hook asks Claude Code to keep Claude for one more
# step ({"decision":"block"}). stop_hook_active is passed through so the step
# Claude takes because of a nudge is never nudged again.
$nudgePayload = @{
    stop_hook_active = ($hookInput.stop_hook_active -eq $true)
    tool_calls       = $toolCalls
} | ConvertTo-Json -Compress
try {
    $nudge = Invoke-RestMethod -Uri "http://127.0.0.1:$port/nudge" -Method POST `
        -Body $nudgePayload -ContentType "application/json; charset=utf-8" -TimeoutSec 3
    if ($nudge -and $nudge.reason) {
        [Console]::Out.Write((@{ decision = "block"; reason = [string]$nudge.reason } | ConvertTo-Json -Compress))
    }
} catch {
    # silent
}
exit 0
