$root = Split-Path -Parent $PSScriptRoot
Set-Location $root
# Garante Node 22 (Vite exige 20.19+ ou 22.12+); o Node 16 do PATH padrão não serve.
$env:PATH = "C:\Program Files\nodejs;" + $env:PATH
function Stop-OnPort($port) {
  Get-NetTCPConnection -LocalPort $port -State Listen -ErrorAction SilentlyContinue | ForEach-Object { Stop-Process -Id $_.OwningProcess -Force -ErrorAction SilentlyContinue }
}
$node = (Get-Command node).Source
Stop-OnPort 3101; Stop-OnPort 5173; Start-Sleep -Seconds 2
Start-Process -FilePath $node -ArgumentList 'server.cjs' -WorkingDirectory $root -WindowStyle Hidden
Start-Process -FilePath (Get-Command npm.cmd).Source -ArgumentList 'run','dev' -WorkingDirectory $root -WindowStyle Hidden
