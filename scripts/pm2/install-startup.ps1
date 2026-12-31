$ErrorActionPreference = "Stop"
$root = (Resolve-Path (Join-Path $PSScriptRoot "../..")).Path
$node = (Get-Command node.exe -CommandType Application | Select-Object -First 1).Source
$pm2 = Join-Path $root "node_modules/pm2/bin/pm2"
$config = Join-Path $root "ecosystem.config.js"
if (!(Test-Path -LiteralPath $pm2) -or !(Test-Path -LiteralPath $config)) {
  throw "Install project dependencies and locate ecosystem.config.js first."
}
$startup = [Environment]::GetFolderPath("Startup")
if (!$startup) { throw "Windows Startup folder was not found." }
$shortcutPath = Join-Path $startup "Jarvis PM2.lnk"
$sh = New-Object -ComObject WScript.Shell
if (Test-Path -LiteralPath $shortcutPath) {
  $existing = $sh.CreateShortcut($shortcutPath)
  if ($existing.Arguments -notlike "*$pm2*") {
    throw "A different shortcut already uses the name Jarvis PM2."
  }
}
$shortcut = $sh.CreateShortcut($shortcutPath)
$shortcut.TargetPath = $node
$shortcut.Arguments = '"' + $pm2 + '" startOrRestart "' + $config + '" --update-env'
$shortcut.WorkingDirectory = $root
$shortcut.Description = "Start Jarvis API and web services with PM2 at Windows sign-in."
$shortcut.WindowStyle = 7
$shortcut.Save()
Write-Host "Created Windows sign-in shortcut: $shortcutPath"

