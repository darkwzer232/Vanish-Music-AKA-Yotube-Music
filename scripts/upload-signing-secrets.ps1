# Gives GitHub Actions the signing keys, as encrypted repository secrets. Run it yourself, once.
param([string]$Dir = (Join-Path $env:USERPROFILE '.vanish-signing'), [string]$Repo = 'darkwzer232/Vanish-Music-AKA-Youtube-Music')
$ErrorActionPreference = 'Stop'
function Send([string]$name, [string]$value) {
  $value | gh secret set $name --repo $Repo
  if ($LASTEXITCODE) { throw "gh could not set $name" }
}
Send 'ANDROID_KEYSTORE_BASE64' ([Convert]::ToBase64String([IO.File]::ReadAllBytes((Join-Path $Dir 'android.p12'))))
Send 'ANDROID_KEYSTORE_PASSWORD' ([IO.File]::ReadAllText((Join-Path $Dir 'android.password')))
Send 'TAURI_SIGNING_PRIVATE_KEY' ([IO.File]::ReadAllText((Join-Path $Dir 'updater.key')))
Send 'TAURI_SIGNING_PRIVATE_KEY_PASSWORD' ([IO.File]::ReadAllText((Join-Path $Dir 'updater.password')))
'Done.'
