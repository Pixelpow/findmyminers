# Construit une version Windows portable de FindMyMiners :
#   release/FindMyMiners-win64.zip
# Contenu : build Next.js standalone + node.exe embarqué + lanceur et scripts
# d'aide du dépôt. L'utilisateur final dézippe et double-clique
# « Demarrer-FindMyMiners.bat » : aucune installation de Node requise.
#
# Usage :  powershell -ExecutionPolicy Bypass -File scripts/build-windows.ps1
#          ... -SkipBuild   pour empaqueter le build déjà présent dans .next
#
# Le lanceur, le LISEZMOI et les scripts d'aide sont COPIÉS depuis la racine
# du dépôt : le zip ne peut plus embarquer une vieille copie écrite ici.

param([switch]$SkipBuild)

$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$repo = Split-Path -Parent $root
Set-Location $root

if ($SkipBuild) {
  Write-Host '[1/5] Build conservé (-SkipBuild).'
} else {
  Write-Host '[1/5] Build Next.js (standalone)...'
  npm run build
  if ($LASTEXITCODE -ne 0) { throw 'npm run build a échoué' }
}
if (-not (Test-Path "$root\.next\standalone\server.js")) { throw 'Build standalone introuvable : lance le script sans -SkipBuild.' }

$rel = Join-Path $root 'release\FindMyMiners-win64'
if (Test-Path $rel) { Remove-Item -Recurse -Force $rel }
New-Item -ItemType Directory -Force "$rel\app" | Out-Null

Write-Host '[2/5] Assemblage du runtime standalone...'
Copy-Item -Recurse "$root\.next\standalone\*" "$rel\app\"
New-Item -ItemType Directory -Force "$rel\app\.next\static" | Out-Null
Copy-Item -Recurse "$root\.next\static\*" "$rel\app\.next\static\"
Copy-Item -Recurse "$root\public" "$rel\app\public"
Copy-Item "$root\.env.example" "$rel\app\.env.example"
# Garantit un dossier data VIDE : jamais de données locales (config, comptes, clés) dans le zip.
if (Test-Path "$rel\app\data") { Remove-Item -Recurse -Force "$rel\app\data" }
New-Item -ItemType Directory -Force "$rel\app\data" | Out-Null

Write-Host '[3/5] Runtime Node...'
New-Item -ItemType Directory -Force "$rel\node" | Out-Null
$localNode = Join-Path $repo 'node\node.exe'
if (Test-Path $localNode) {
  # Le node.exe déjà éprouvé avec l'application, plutôt qu'une version jamais essayée.
  Copy-Item $localNode "$rel\node\node.exe"
  Write-Host "      node.exe local : $(& $localNode --version)"
} else {
  $nodeUrl = 'https://nodejs.org/dist/latest-v24.x/win-x64/node.exe'
  Invoke-WebRequest -Uri $nodeUrl -OutFile "$rel\node\node.exe" -UseBasicParsing
}

Write-Host '[4/5] Lanceur, scripts d''aide et documentation...'
$shipped = @(
  'Demarrer-FindMyMiners.bat',
  'Installer-demarrage-auto.bat',
  'Retirer-demarrage-auto.bat',
  'Installer-surveillance.bat',
  'Retirer-surveillance.bat',
  'Surveillance-FindMyMiners.ps1',
  'LISEZMOI.txt',
  'LICENSE'
)
foreach ($name in $shipped) {
  $source = Join-Path $repo $name
  if (-not (Test-Path $source)) { throw "Fichier manquant à la racine du dépôt : $name" }
  Copy-Item $source (Join-Path $rel $name)
}

Write-Host '      Essai de démarrage du paquet...'
# Le paquet doit démarrer SEUL, avec ses propres modules : un fichier oublié
# par le build ne se voit qu'ici (l'application du dépôt, elle, a tout
# node_modules sous la main). Un paquet qui ne démarre pas n'est pas zippé.
$smokePort = 3199
$env:PORT = "$smokePort"; $env:HOSTNAME = '127.0.0.1'; $env:NODE_ENV = 'production'; $env:LOCAL_MODE = '1'
$smoke = Start-Process -FilePath "$rel\node\node.exe" -ArgumentList 'app\server.js' -WorkingDirectory $rel -PassThru -WindowStyle Hidden -RedirectStandardError "$rel\essai.err" -RedirectStandardOutput "$rel\essai.out"
try {
  $ready = $false
  foreach ($i in 1..20) {
    Start-Sleep -Seconds 2
    if ($smoke.HasExited) { break }
    try { if ((Invoke-WebRequest "http://127.0.0.1:$smokePort/api/health" -UseBasicParsing -TimeoutSec 5).StatusCode -eq 200) { $ready = $true; break } } catch {}
  }
  if (-not $ready) { throw "Le paquet ne démarre pas :`n$(Get-Content "$rel\essai.err" -Raw)" }
  foreach ($path in '/dashboard', '/overclock', '/alerts', '/settings', '/api/miner/fleet', '/api/app/version') {
    $status = (Invoke-WebRequest "http://127.0.0.1:$smokePort$path" -UseBasicParsing -TimeoutSec 30).StatusCode
    if ($status -ne 200) { throw "Le paquet répond $status sur $path" }
  }
  Write-Host '      Le paquet démarre et sert ses pages.'
} finally {
  if (-not $smoke.HasExited) { Stop-Process -Id $smoke.Id -Force }
  Start-Sleep -Seconds 1
  Remove-Item "$rel\essai.err", "$rel\essai.out" -ErrorAction SilentlyContinue
  # L'essai a écrit dans data (base, sauvegarde du jour) : le zip repart d'un dossier vide.
  Remove-Item -Recurse -Force "$rel\app\data"
  New-Item -ItemType Directory -Force "$rel\app\data" | Out-Null
}

Write-Host '[5/5] Compression...'
$zip = Join-Path $root 'release\FindMyMiners-win64.zip'
if (Test-Path $zip) { Remove-Item -Force $zip }
Compress-Archive -Path $rel -DestinationPath $zip

$version = (Get-Content "$root\package.json" -Raw | ConvertFrom-Json).version
Write-Host ''
Write-Host "OK -> $zip  (version $version, $([math]::Round((Get-Item $zip).Length / 1MB)) Mo)"
