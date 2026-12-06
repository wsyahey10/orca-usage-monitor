<#
.SYNOPSIS
  Captures every panel and status-bar screenshot for visual review.

.DESCRIPTION
  Run from a terminal OUTSIDE Orca, with Orca minimized: `orca plugin shot --scenario`, `--act`
  and `--theme` only work while Orca's window is hidden or minimized. Each shot retries until the
  window is minimized (up to -TimeoutMinutes), and a shot whose requested theme was not applied
  is discarded. Screenshots go to -OutDir, outside the plugin folder, so the development plugin
  is not reloaded.

  Scenario shots use synthetic data from src/fixtures.ts. The "live-details" shots open the real
  panel with real quota and expand the provider details.

.EXAMPLE
  powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\capture-screenshots.ps1
#>
param(
  [string]$OutDir = (Join-Path (Split-Path $PSScriptRoot -Parent | Split-Path -Parent) 'orca-usage-monitor-screenshots'),
  [string]$Orca = $(if ($env:ORCA_CLI_COMMAND) { $env:ORCA_CLI_COMMAND } else { Join-Path $env:LOCALAPPDATA 'Programs\orca\resources\bin\orca.exe' }),
  [int]$TimeoutMinutes = 10,
  # Capture only these shots (names as in results.json), comma-separated. Under
  # `powershell -File` the list arrives as one string, so it is split here.
  [string[]]$Only = @(),
  # Refuse to start unless exactly this many shots are selected (0 = no check).
  [int]$Expect = 0,
  # Print the selected shots and exit without capturing.
  [switch]$DryRun
)
$ErrorActionPreference = 'Stop'
$plugin = Split-Path $PSScriptRoot -Parent
Set-Location $plugin
New-Item -ItemType Directory -Force $OutDir | Out-Null
$deadline = (Get-Date).AddMinutes($TimeoutMinutes)
$results = New-Object System.Collections.Generic.List[object]

# --act JSON for Windows PowerShell 5.1: it does not quote an argument that already contains a
# quote, so a literal space splits the JSON into several arguments. Spaces are written as the
# JSON escape backslash-u-0020 and quotes are backslash-escaped. PowerShell 7 passes arguments
# as is. The escape is assembled from pieces so no editor or tool can decode it into a space.
$space = [string][char]92 + 'u0020'
$labels = @('Antigravity details', 'Codex details')
$act = '[' + (($labels | ForEach-Object { '{"toggle":{"label":"' + $_.Replace(' ', $space) + '"}}' }) -join ',') + ']'
if ($act.Contains(' ')) { throw 'internal: --act JSON still contains a space' }
if ($PSVersionTable.PSVersion.Major -lt 7) { $act = $act.Replace('"', '\"') }

# Every shot, in capture order.
$plan = New-Object System.Collections.Generic.List[object]
function Add-Shot([string]$Name, [string[]]$ShotArgs) { $plan.Add([pscustomobject]@{ Name = $Name; Args = $ShotArgs }) }
foreach ($theme in 'dark', 'light') {
  # offline first: right after "loading" its shot showed the previous scenario's state.
  foreach ($s in 'offline', 'live', 'stale', 'warning', 'unavailable', 'loading') {
    Add-Shot "$s-$theme" @('.', '--scenario', $s, '--theme', $theme, '--width', '340')
  }
  foreach ($s in 'live', 'warning') {
    Add-Shot "$s-$theme-narrow" @('.', '--scenario', $s, '--theme', $theme, '--width', '260')
  }
  Add-Shot "live-details-$theme" @('wsyahey10.usage-monitor', '--panel', 'usage-monitor', '--theme', $theme, '--width', '340', '--act', $act)
  Add-Shot "live-details-$theme-narrow" @('wsyahey10.usage-monitor', '--panel', 'usage-monitor', '--theme', $theme, '--width', '260', '--act', $act)
  Add-Shot "status-bar-$theme" @('wsyahey10.usage-monitor', '--status-bar', '--theme', $theme)
}

$selected = $plan.ToArray()
$wanted = @($Only | ForEach-Object { $_ -split ',' } | ForEach-Object { $_.Trim() } | Where-Object { $_ })
if ($PSBoundParameters.ContainsKey('Only')) {
  if (-not $wanted.Count) { throw '-Only was given but names no screenshots.' }
  $known = @($plan.ToArray() | ForEach-Object { $_.Name })
  $unknown = @($wanted | Where-Object { $known -notcontains $_ })
  if ($unknown.Count) { throw "Unknown screenshot name(s): $($unknown -join ', '). Known: $($known -join ', ')" }
  $selected = @($plan.ToArray() | Where-Object { $wanted -contains $_.Name })
}
Write-Host "$($selected.Count) screenshot(s) selected: $(($selected | ForEach-Object { $_.Name }) -join ', ')"
if ($Expect -and $selected.Count -ne $Expect) { throw "Expected $Expect screenshot(s) but $($selected.Count) are selected; nothing was captured." }
if ($DryRun) { $selected | ForEach-Object { Write-Host "  $($_.Name): $($_.Args -join ' ')" }; return }

function Invoke-Shot([string]$Name, [string[]]$ShotArgs) {
  $out = Join-Path $OutDir "$Name.png"
  while ($true) {
    $json = & $Orca plugin shot @ShotArgs --out $out --json 2>$null | Out-String
    $r = $null; try { $r = $json | ConvertFrom-Json } catch {}
    if ($r -and $r.ok) {
      if ($r.result.themeApplied -eq $false) {
        Remove-Item $out -ErrorAction SilentlyContinue
        Write-Host "SKIP $Name (theme not applied: $($r.result.themeReason))"
        $results.Add([pscustomobject]@{ name = $Name; status = 'theme-not-applied' }); return
      }
      Write-Host "ok   $Name"
      $results.Add([pscustomobject]@{ name = $Name; status = 'ok'; theme = $r.result.theme; settled = $r.result.settled; errors = @($r.result.errors).Count }); return
    }
    $msg = if ($r) { $r.error.message } else { ($json -split "`n")[0] }
    if ($msg -notmatch 'hidden or minimized') {
      Write-Host "FAIL $Name : $msg"
      $results.Add([pscustomobject]@{ name = $Name; status = 'failed'; message = $msg }); return
    }
    if ((Get-Date) -gt $deadline) { Write-Host "TIMEOUT waiting for Orca to be minimized"; throw 'timeout' }
    Write-Host "     waiting for Orca to be minimized..."
    Start-Sleep -Seconds 3
  }
}

try {
  foreach ($shot in $selected) { Invoke-Shot $shot.Name $shot.Args }
} finally {
  $file = Join-Path $OutDir $(if ($wanted.Count) { 'results-retry.json' } else { 'results.json' })
  # ToArray(): Windows PowerShell 5.1 cannot serialize @(List[object]) ("Argument types do not match").
  ConvertTo-Json -InputObject $results.ToArray() -Depth 3 | Set-Content $file -Encoding utf8
  $ok = @($results.ToArray() | Where-Object status -eq 'ok').Count
  Write-Host "`n$ok of $($results.Count) screenshots captured in $OutDir. You can restore Orca now."
}
