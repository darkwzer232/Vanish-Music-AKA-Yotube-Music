# Makes the project's two signing keys once: the Android keystore and the updater key (Windows).
# They live outside the repository. Losing them means no update can ever be installed over an
# existing app, so an existing folder is never overwritten.
param([string]$Dir = (Join-Path $env:USERPROFILE '.vanish-signing'))
$ErrorActionPreference = 'Stop'
if (Test-Path $Dir) { throw "$Dir already exists" }
New-Item -ItemType Directory $Dir | Out-Null
icacls $Dir /inheritance:r /grant:r "$($env:USERNAME):(OI)(CI)F" | Out-Null

function New-Password {
  $b = New-Object byte[] 24
  [Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($b)
  -join ($b | ForEach-Object { $_.ToString('x2') })
}
function Save([string]$name, [string]$text) { [IO.File]::WriteAllText((Join-Path $Dir $name), $text) }

$env:VANISH_KEYSTORE_PASSWORD = New-Password
Save 'android.password' $env:VANISH_KEYSTORE_PASSWORD
$keytool = if ($env:JAVA_HOME) { Join-Path $env:JAVA_HOME 'bin\keytool.exe' } else { 'C:\Android\jdk17\bin\keytool.exe' }
$ErrorActionPreference = 'Continue'
& $keytool -genkeypair -keystore (Join-Path $Dir 'android.p12') -storetype PKCS12 -alias vanish -keyalg RSA -keysize 4096 `
  -validity 18250 -dname 'CN=Vanish Sound' -storepass:env VANISH_KEYSTORE_PASSWORD 2>$null
if ($LASTEXITCODE) { throw 'keytool failed' }

$pw = New-Password
Save 'updater.password' $pw
& pnpm.cmd tauri signer generate --ci -w (Join-Path $Dir 'updater.key') -p $pw *> $null
if (-not (Test-Path (Join-Path $Dir 'updater.key.pub'))) { throw 'tauri signer failed' }
"Keys: $Dir"
Get-ChildItem $Dir | ForEach-Object { "$($_.Name) $($_.Length)" }
