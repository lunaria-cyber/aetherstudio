# Build AetherStudio.exe on Windows (needs Go 1.22+): .\build.ps1
$ErrorActionPreference = "Stop"
New-Item -ItemType Directory -Force dist | Out-Null
$env:CGO_ENABLED = "0"
go build -trimpath -ldflags "-H windowsgui -s -w" -o dist\AetherStudio.exe .
Write-Host "Built dist\AetherStudio.exe"
