param(
  [string]$InstallDir = "$HOME\TG_Guard_Pro",
  [string]$Repository = $env:TG_GUARD_REPO,
  [string]$Branch = "main",
  [string]$SourceDir = "",
  [switch]$FreshSetup,
  [switch]$PrepareOnly
)

$ErrorActionPreference = "Stop"
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8

$nodeVersion = & node -p "process.versions.node.split('.')[0]" 2>$null
if (-not $nodeVersion -or [int]$nodeVersion -lt 20) {
  throw "需要 Node.js 20 或更高版本（推荐 22 LTS）：https://nodejs.org/zh-cn/download"
}

function Get-SystemProxyUrl {
  foreach ($name in @("HTTPS_PROXY", "https_proxy", "HTTP_PROXY", "http_proxy")) {
    $v = [Environment]::GetEnvironmentVariable($name)
    if ($v) { if ($v -match '://') { return $v } else { return "http://$v" } }
  }
  try {
    $inet = Get-ItemProperty "HKCU:\Software\Microsoft\Windows\CurrentVersion\Internet Settings" -ErrorAction Stop
    if ($inet.ProxyEnable -eq 1 -and $inet.ProxyServer) {
      $raw = [string]$inet.ProxyServer
      if ($raw -match '=') {
        $parts = @{}
        foreach ($part in $raw.Split(';')) {
          $kv = $part.Split('=', 2)
          if ($kv.Count -eq 2) { $parts[$kv[0].Trim().ToLower()] = $kv[1].Trim() }
        }
        $chosen = if ($parts['https']) { $parts['https'] } elseif ($parts['http']) { $parts['http'] } else { ($parts.Values | Select-Object -First 1) }
        return $(if ($chosen -match '://') { $chosen } else { "http://$chosen" })
      }
      return $(if ($raw -match '://') { $raw } else { "http://$raw" })
    }
  } catch {}
  return $null
}

function Invoke-CurlDownload($url, $outFile, $proxyUrl) {
  $args = @('-L', '--fail', '-sS', '--max-time', '180', '-H', 'User-Agent: tg-guard-installer', '-o', $outFile)
  if ($proxyUrl) { $args += @('-x', $proxyUrl) }
  $args += $url
  & curl.exe @args
  return ($LASTEXITCODE -eq 0 -and (Test-Path $outFile) -and (Get-Item $outFile).Length -gt 20000)
}

$scriptRoot = if ($PSScriptRoot) { Split-Path -Parent $PSScriptRoot } else { "" }
if (-not $SourceDir -and $scriptRoot -and (Test-Path (Join-Path $scriptRoot "package.json")) -and (Test-Path (Join-Path $scriptRoot "src\index.js"))) {
  $SourceDir = $scriptRoot
}

$tempRoot = Join-Path $env:TEMP ("tg-guard-install-" + [guid]::NewGuid().ToString("N"))
New-Item -ItemType Directory -Force -Path $tempRoot | Out-Null
$proxy = Get-SystemProxyUrl
try {
  $sourceRoot = $SourceDir
  if (-not $sourceRoot) {
    if (-not $Repository -or $Repository -notmatch '^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$') {
      throw "远程安装请传入 -Repository '你的GitHub用户名/仓库名'（或设置环境变量 TG_GUARD_REPO）。"
    }
    $zipPath = Join-Path $tempRoot "source.zip"
    $urls = @(
      "https://api.github.com/repos/$Repository/zipball/$Branch",
      "https://github.com/$Repository/archive/refs/heads/$Branch.zip",
      "https://codeload.github.com/$Repository/zip/refs/heads/$Branch"
    )
    $downloaded = $false
    foreach ($u in $urls) {
      if (Invoke-CurlDownload $u $zipPath $proxy) { $downloaded = $true; break }
    }
    if (-not $downloaded) { throw "无法从 GitHub 下载 $Repository（已尝试 API、GitHub 与 codeload 三个地址）。请检查网络/代理。" }
    Expand-Archive -Path $zipPath -DestinationPath (Join-Path $tempRoot "unzip") -Force
    $sourceRoot = Get-ChildItem (Join-Path $tempRoot "unzip") -Directory | Select-Object -First 1 -ExpandProperty FullName
  }

  $sourceRoot = (Resolve-Path $sourceRoot).Path
  $targetFull = [IO.Path]::GetFullPath($InstallDir)
  if ($sourceRoot.TrimEnd('\') -ne $targetFull.TrimEnd('\')) {
    $oldWj = $null
    if (Test-Path (Join-Path $targetFull "wrangler.json")) {
      try { $oldWj = Get-Content (Join-Path $targetFull "wrangler.json") -Raw | ConvertFrom-Json } catch {}
    }
    New-Item -ItemType Directory -Force -Path $targetFull | Out-Null
    foreach ($dir in @("src", "scripts", "migrations", "test")) {
      $dest = Join-Path $targetFull $dir
      if (Test-Path $dest) { Remove-Item $dest -Recurse -Force }
      if (Test-Path (Join-Path $sourceRoot $dir)) { Copy-Item (Join-Path $sourceRoot $dir) $dest -Recurse -Force }
    }
    foreach ($file in @("package.json", "package-lock.json", "wrangler.json", ".dev.vars.example", ".gitignore")) {
      if (Test-Path (Join-Path $sourceRoot $file)) { Copy-Item (Join-Path $sourceRoot $file) (Join-Path $targetFull $file) -Force }
    }
    # 保留本机已有的真实 database_id、Worker/D1 名称与 .dev.vars
    if ($null -ne $oldWj -and $oldWj.d1_databases[0].database_id) {
      $oldId = [string]$oldWj.d1_databases[0].database_id
      if (-not $oldId.StartsWith('<') -and $oldId -ne '00000000-0000-0000-0000-000000000000') {
        $dstWjPath = Join-Path $targetFull "wrangler.json"
        $mergedWj = Get-Content $dstWjPath -Raw | ConvertFrom-Json
        if ($oldWj.name) { $mergedWj.name = $oldWj.name }
        $mergedWj.d1_databases[0].database_id = $oldId
        if ($oldWj.d1_databases[0].database_name) { $mergedWj.d1_databases[0].database_name = $oldWj.d1_databases[0].database_name }
        $jsonText = $mergedWj | ConvertTo-Json -Depth 20
        [System.IO.File]::WriteAllText($dstWjPath, $jsonText, [System.Text.UTF8Encoding]::new($false))
      }
    }
  } else {
    $targetFull = $sourceRoot
  }

  Push-Location $targetFull
  try {
    npm install --no-audit --no-fund
    if ($LASTEXITCODE -ne 0) { throw "npm install 失败" }
    if ($PrepareOnly) {
      Write-Host "✅ 代码已准备到 $targetFull（PrepareOnly，未部署）"
    } else {
      $wj = Get-Content "wrangler.json" -Raw | ConvertFrom-Json
      $dbId = [string]$wj.d1_databases[0].database_id
      $hasRealId = $dbId -and -not $dbId.StartsWith('<') -and $dbId -ne '00000000-0000-0000-0000-000000000000'
      $setupArgs = @("scripts/setup-local.mjs")
      $stateFile = Join-Path $targetFull ".guard-state.json"
      $setupCompleted = $false
      if (Test-Path $stateFile) {
        try { $setupCompleted = (Get-Content $stateFile -Raw | ConvertFrom-Json).setupComplete -eq $true } catch {}
      }
      # 只有首次完整初始化（含 Webhook 绑定）已成功落盘才自动进入快速更新；中途断网会重跑完整初始化。
      if (-not $FreshSetup -and $hasRealId -and $setupCompleted) { $setupArgs += "--update" }
      & node @setupArgs
      if ($LASTEXITCODE -ne 0) { throw "部署脚本返回非零退出码；重跑同一命令可断点续装（同名 D1 会自动复用）。" }
    }
  } finally { Pop-Location }
} finally {
  Remove-Item $tempRoot -Recurse -Force -ErrorAction SilentlyContinue
}
