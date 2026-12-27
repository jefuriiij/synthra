# SessionStart + PreCompact hook — Windows PowerShell.
# Reads .synthra-graph/mcp_port, calls GET /prime, prints the primer to stdout
# (Claude Code appends stdout to the session's system prompt). Always exits 0;
# any failure leaves Claude with the prompt it would have gotten without Synthra.

$ErrorActionPreference = "SilentlyContinue"

# Claude Code talks to hooks in UTF-8. PowerShell 5.1 uses the console code
# page instead, which turned every accent and arrow into junk (v0.49).
try {
    [Console]::InputEncoding = New-Object System.Text.UTF8Encoding($false)
    [Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)
} catch {}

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

# "startup" is a new chat, "resume" and "compact" go on with an old one. The
# doctor uses it to see whether a new chat reached Synthra's tools (v0.55).
$query = ""
try {
    $source = [string](([Console]::In.ReadToEnd() | ConvertFrom-Json).source)
    if ($source -match '^[a-z]{1,20}$') { $query = "?source=$source" }
} catch {}

try {
    $resp = Invoke-RestMethod -Uri "http://127.0.0.1:$port/prime$query" -Method GET -TimeoutSec 3
    if ($resp.primer) { Write-Output $resp.primer }
} catch {
    # silent on failure — Claude continues without the primer
}
exit 0
