# Signing keys

Every release is signed with the same two keys, so installed copies can update themselves.

| File in `%USERPROFILE%\.vanish-signing` | For |
|---|---|
| `android.p12`, `android.password` | the APK; Android installs an update only over an app with the same signature |
| `updater.key`, `updater.password` | the Windows installer, checked by the in-app updater (public key in `src-tauri/tauri.conf.json`) |

- `new-signing-keys.ps1` makes them once and never overwrites them.
- `upload-signing-secrets.ps1` stores them as GitHub Actions secrets (needs `gh auth login`).
- Keep a copy of the folder somewhere safe and private. Without the keys no update can be
  installed over existing copies. Anyone who has them can publish an update that users' apps accept.

The updater key is not a Windows code-signing certificate: SmartScreen still warns about an
unknown publisher on the first install.

Local signed build (Git Bash):

```bash
K=~/.vanish-signing
export VANISH_KEYSTORE="$(cygpath -m $K/android.p12)" VANISH_KEYSTORE_PASSWORD="$(cat $K/android.password)"
export TAURI_SIGNING_PRIVATE_KEY="$(cat $K/updater.key)" TAURI_SIGNING_PRIVATE_KEY_PASSWORD="$(cat $K/updater.password)"
pnpm tauri build
pnpm tauri android build --apk --target aarch64
```
