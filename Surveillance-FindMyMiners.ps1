# Surveillance de FindMyMiners lui-meme.
#
# FindMyMiners previent quand un mineur tombe ; mais si c'est FindMyMiners qui
# s'arrete, plus personne ne previent. Ce script, lance toutes les dix minutes
# par le Planificateur de taches (voir Installer-surveillance.bat), interroge
# http://localhost:3000/api/health. Si le serveur ne repond pas, ou s'il
# repond mais ne mesure plus rien depuis cinq minutes, il envoie UN message
# sur le webhook (Discord, Slack) et le Telegram deja regles dans
# l'application, puis un second quand tout est revenu.
#
# Il ne touche a rien : ni aux mineurs, ni au serveur, ni a la configuration.

$ErrorActionPreference = 'Stop'
$racine = Split-Path -Parent $MyInvocation.MyCommand.Path
$donnees = Join-Path $racine 'app\data'
$temoin = Join-Path $donnees 'surveillance-alerte.txt'

# Etat du serveur : 'ok', ou la raison de la panne.
$probleme = $null
try {
    $sante = Invoke-RestMethod -Uri 'http://localhost:3000/api/health' -TimeoutSec 15
    if ($sante.status -eq 'stalled') {
        $probleme = "FindMyMiners répond, mais n'a rien mesuré depuis $([math]::Round($sante.loopAgeSeconds / 60)) minutes."
    }
} catch {
    $probleme = "FindMyMiners ne répond plus sur ce PC ($env:COMPUTERNAME). Les alertes et les automatismes sont arrêtés."
}

function Envoyer([string]$message) {
    $config = Get-ChildItem -Path $donnees -Filter 'dashboard-config-*.json' -ErrorAction SilentlyContinue |
        Where-Object { $_.Name -notmatch 'demo' } | Select-Object -First 1
    if (-not $config) { return }
    $alertes = (Get-Content -Raw -Encoding UTF8 $config.FullName | ConvertFrom-Json).alerts
    if ($alertes.webhookUrl) {
        try {
            $corps = @{ content = $message; text = $message } | ConvertTo-Json
            Invoke-RestMethod -Uri $alertes.webhookUrl -Method Post -ContentType 'application/json; charset=utf-8' -Body ([Text.Encoding]::UTF8.GetBytes($corps)) -TimeoutSec 15 | Out-Null
        } catch { }
    }
    if ($alertes.telegramBotToken -and $alertes.telegramChatId) {
        try {
            $corps = @{ chat_id = $alertes.telegramChatId; text = $message } | ConvertTo-Json
            Invoke-RestMethod -Uri "https://api.telegram.org/bot$($alertes.telegramBotToken)/sendMessage" -Method Post -ContentType 'application/json; charset=utf-8' -Body ([Text.Encoding]::UTF8.GetBytes($corps)) -TimeoutSec 15 | Out-Null
        } catch { }
    }
}

# Un seul message par panne : le temoin dit qu'elle est deja signalee.
if ($probleme) {
    if (-not (Test-Path $temoin)) {
        Envoyer "🚨 $probleme"
        Set-Content -Path $temoin -Value (Get-Date -Format o) -Encoding UTF8
    }
} elseif (Test-Path $temoin) {
    Envoyer '✅ FindMyMiners tourne de nouveau.'
    Remove-Item $temoin -Force
}
