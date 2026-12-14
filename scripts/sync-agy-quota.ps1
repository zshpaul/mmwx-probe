<#
.SYNOPSIS
  Sync sanitized local AGY quota summary to mmwx-probe (/quota/agy).

.DESCRIPTION
  Reads local AGY quota via `agy.exe --print-timeout 15s --output-format json -p "/usage"`
  (or an optional JSON fixture via -InputJsonPath), extracts only sanitized summary fields
  (source_id, source_label, remaining percentages, and UTC reset timestamps), and posts
  them to the Worker endpoint using Bearer token authentication. No credentials, tokens,
  emails, or raw descriptions are ever uploaded.
#>
[CmdletBinding()]
param(
  [string]$EndpointUrl = "",
  [string]$Token = "",
  [string]$AgyBin = "",
  [string]$SourceId = "",
  [string]$SourceLabel = "",
  [string]$EnvFile = "",
  [string]$LogFile = "",
  [string]$InputJsonPath = "",
  [switch]$GeminiOnly,
  [switch]$DryRun
)

Set-StrictMode -Version Latest
$ErrorActionPreference = "Stop"

function Write-SyncLog {
  param([string]$Path, [string]$Message)
  if (-not $Path) { return }
  try {
    $ts = [DateTimeOffset]::Now.ToString("yyyy-MM-dd HH:mm:ss zzz", [System.Globalization.CultureInfo]::InvariantCulture)
    $entry = "[$ts] $Message"
    $lines = @()
    if (Test-Path -LiteralPath $Path) {
      $lines = @(Get-Content -LiteralPath $Path -Encoding UTF8 -ErrorAction SilentlyContinue | Select-Object -Last 29)
    }
    $lines += $entry
    Set-Content -LiteralPath $Path -Value $lines -Encoding UTF8
  } catch {
    # Ignore log write errors
  }
}

function Read-DotEnvFile {
  param([string]$Path)
  $map = @{}
  if (-not $Path -or -not (Test-Path -LiteralPath $Path)) {
    return $map
  }
  foreach ($rawLine in Get-Content -LiteralPath $Path -Encoding UTF8) {
    $line = $rawLine.Trim()
    if (-not $line -or $line.StartsWith("#")) { continue }
    $idx = $line.IndexOf("=")
    if ($idx -lt 1) { continue }
    $key = $line.Substring(0, $idx).Trim()
    $val = $line.Substring($idx + 1).Trim()
    if (($val.StartsWith('"') -and $val.EndsWith('"')) -or ($val.StartsWith("'") -and $val.EndsWith("'"))) {
      if ($val.Length -ge 2) {
        $val = $val.Substring(1, $val.Length - 2)
      }
    }
    $map[$key] = $val
  }
  return $map
}

function Resolve-Setting {
  param(
    [string]$ParamValue,
    [hashtable]$EnvMap,
    [string[]]$Names,
    [string]$DefaultValue = ""
  )
  if ($ParamValue -and $ParamValue.Trim()) { return $ParamValue.Trim() }
  foreach ($name in $Names) {
    $envVal = [Environment]::GetEnvironmentVariable($name)
    if ($envVal -and $envVal.Trim()) { return $envVal.Trim() }
    if ($EnvMap.ContainsKey($name) -and $EnvMap[$name] -and $EnvMap[$name].Trim()) {
      return $EnvMap[$name].Trim()
    }
  }
  return $DefaultValue
}

function Resolve-AgyBinary {
  param([string]$ExplicitPath)
  if ($ExplicitPath) {
    if (Test-Path -LiteralPath $ExplicitPath) { return $ExplicitPath }
    throw "Configured AGY binary not found: $ExplicitPath"
  }
  $cmd = Get-Command agy -ErrorAction SilentlyContinue
  if ($cmd -and $cmd.Source) { return $cmd.Source }
  $localPath = Join-Path $env:LOCALAPPDATA "agy\bin\agy.exe"
  if (Test-Path -LiteralPath $localPath) { return $localPath }
  throw "Local agy.exe not found in PATH or $localPath"
}

function Normalize-UtcIso {
  param([object]$RawValue)
  if ($null -eq $RawValue) { return $null }
  $text = [string]$RawValue
  if (-not $text -or -not $text.Trim()) { return $null }
  $dto = [DateTimeOffset]::Parse($text.Trim(), [System.Globalization.CultureInfo]::InvariantCulture)
  return $dto.ToUniversalTime().ToString("yyyy-MM-ddTHH:mm:ssZ", [System.Globalization.CultureInfo]::InvariantCulture)
}

function Clamp-Percent {
  param([object]$Fraction)
  if ($null -eq $Fraction) { return $null }
  $num = [double]$Fraction
  if ([double]::IsNaN($num) -or [double]::IsInfinity($num)) { return $null }
  $pct = [int][Math]::Round($num * 100.0)
  if ($pct -lt 0) { return 0 }
  if ($pct -gt 100) { return 100 }
  return $pct
}

function Build-SanitizedAgyPayload {
  param(
    [object]$UsagePayload,
    [string]$ResolvedSourceId,
    [string]$ResolvedSourceLabel
  )
  if ($null -eq $UsagePayload -or $UsagePayload.status -ne "SUCCESS" -or $null -eq $UsagePayload.command -or $UsagePayload.command.name -ne "usage") {
    throw "Invalid AGY /usage JSON response"
  }
  $rawGroups = @($UsagePayload.command.data.groups)
  $groupSpecs = @(
    @{ Match = "gemini models"; Key = "gemini-models"; Title = "AGY · Gemini Models" }
  )

  $outGroups = @()
  foreach ($spec in $groupSpecs) {
    $matched = $null
    foreach ($g in $rawGroups) {
      if ($null -ne $g -and $null -ne $g.name -and ([string]$g.name).Trim().ToLowerInvariant() -eq $spec.Match) {
        $matched = $g
        break
      }
    }
    if ($null -eq $matched) { continue }

    $rem5h = $null
    $rem7d = $null
    $rst5h = $null
    $rst7d = $null

    foreach ($bucket in @($matched.buckets)) {
      if ($null -eq $bucket) { continue }
      $win = [string]$bucket.window
      if ($win -eq "5h") {
        $rem5h = Clamp-Percent $bucket.remaining_fraction
        if ($bucket.PSObject.Properties.Name -contains "reset_time") {
          $rst5h = Normalize-UtcIso $bucket.reset_time
        }
      } elseif ($win -eq "weekly") {
        $rem7d = Clamp-Percent $bucket.remaining_fraction
        if ($bucket.PSObject.Properties.Name -contains "reset_time") {
          $rst7d = Normalize-UtcIso $bucket.reset_time
        }
      }
    }

    if ($null -ne $rem5h -or $null -ne $rem7d) {
      $outGroups += [ordered]@{
        group_key    = $spec.Key
        title        = $spec.Title
        remaining_5h = $rem5h
        remaining_7d = $rem7d
        reset_5h_at  = $rst5h
        reset_7d_at  = $rst7d
      }
    }
  }

  if ($outGroups.Count -eq 0) {
    throw "No supported AGY quota groups found in /usage output"
  }

  return [ordered]@{
    version      = 1
    source_id    = $ResolvedSourceId
    source_label = $ResolvedSourceLabel
    reported_at  = [DateTimeOffset]::UtcNow.ToString("yyyy-MM-ddTHH:mm:ssZ", [System.Globalization.CultureInfo]::InvariantCulture)
    groups       = @($outGroups)
  }
}

$scriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$defaultEnvPath = Join-Path $scriptDir ".env.agy-sync"
$resolvedEnvFile = if ($EnvFile) { $EnvFile } elseif (Test-Path -LiteralPath $defaultEnvPath) { $defaultEnvPath } else { "" }
$resolvedLogFile = if ($LogFile) { $LogFile } elseif (-not $DryRun -and $resolvedEnvFile) { Join-Path (Split-Path -Parent $resolvedEnvFile) "last-sync.log" } else { "" }
$envMap = Read-DotEnvFile -Path $resolvedEnvFile

$resolvedUrl = Resolve-Setting -ParamValue $EndpointUrl -EnvMap $envMap -Names @("AGY_SYNC_URL") -DefaultValue "https://zsh-web.uk/quota/agy"
$resolvedToken = Resolve-Setting -ParamValue $Token -EnvMap $envMap -Names @("AGY_QUOTA_TOKEN", "QUOTA_TOKEN")
$resolvedToken = ($resolvedToken -replace '^(?i)Bearer\s+', '').Trim()
$resolvedAgyBin = Resolve-Setting -ParamValue $AgyBin -EnvMap $envMap -Names @("AGY_BIN")
$resolvedSourceId = Resolve-Setting -ParamValue $SourceId -EnvMap $envMap -Names @("AGY_SOURCE_ID") -DefaultValue "local-agy"
$resolvedSourceLabel = Resolve-Setting -ParamValue $SourceLabel -EnvMap $envMap -Names @("AGY_SOURCE_LABEL") -DefaultValue "local/agy"

try {
  if (-not $DryRun -and -not $resolvedToken) {
    throw "Missing Bearer token. Set AGY_QUOTA_TOKEN in $resolvedEnvFile (or env var) or pass -Token."
  }

  $rawJson = ""
  if ($InputJsonPath) {
    $rawJson = Get-Content -LiteralPath $InputJsonPath -Raw -Encoding UTF8
  } else {
    $binary = Resolve-AgyBinary -ExplicitPath $resolvedAgyBin
    $prevEncoding = [Console]::OutputEncoding
    try {
      [Console]::OutputEncoding = [System.Text.Encoding]::UTF8
      $outputLines = & $binary --print-timeout 15s --output-format json -p "/usage"
      if ($LASTEXITCODE -ne 0) {
        throw "agy CLI exited with code $LASTEXITCODE"
      }
      $rawJson = ($outputLines -join "`n").Trim()
    } finally {
      [Console]::OutputEncoding = $prevEncoding
    }
  }

  $parsedUsage = $rawJson | ConvertFrom-Json
  $payload = Build-SanitizedAgyPayload -UsagePayload $parsedUsage -ResolvedSourceId $resolvedSourceId -ResolvedSourceLabel $resolvedSourceLabel
  $bodyJson = $payload | ConvertTo-Json -Depth 5 -Compress

  if ($DryRun) {
    Write-Output $bodyJson
    exit 0
  }

  $bodyBytes = [System.Text.Encoding]::UTF8.GetBytes($bodyJson)
  $headers = @{
    Authorization = "Bearer $resolvedToken"
    Accept        = "application/json"
  }

  $response = Invoke-RestMethod -Method Post -Uri $resolvedUrl -Headers $headers -ContentType "application/json; charset=utf-8" -Body $bodyBytes -TimeoutSec 20
  $summary = ($response | ConvertTo-Json -Compress)
  Write-SyncLog -Path $resolvedLogFile -Message "OK source_id=$($response.source_id) groups=$($response.groups_stored) synced_at=$($response.synced_at)"
  Write-Output $summary
} catch {
  $errMsg = $_.Exception.Message
  $resp = $null
  if ($_.Exception.PSObject.Properties.Name -contains "Response") {
    $resp = $_.Exception.Response
  }
  if ($null -ne $resp) {
    try {
      $statusCode = [int]$resp.StatusCode
      $stream = $resp.GetResponseStream()
      $reader = New-Object System.IO.StreamReader($stream, [System.Text.Encoding]::UTF8)
      $respBody = $reader.ReadToEnd()
      $reader.Dispose()
      $errMsg = "HTTP $statusCode $respBody"
    } catch {
      # Keep original exception message
    }
  }
  Write-SyncLog -Path $resolvedLogFile -Message "ERROR $errMsg"
  throw $errMsg
}
