# Signing

Muxbird has two separate signatures. They do different jobs.

| | What it is | Who checks it | Status |
|---|---|---|---|
| **Update signature** (minisign, from `tauri signer`) | proves an in-app update really comes from this project | Muxbird itself, with the public key built into `tauri.conf.json` | **Always on.** Every release is signed in CI with the private key from the `TAURI_SIGNING_PRIVATE_KEY` secret. |
| **Authenticode signature** (a code-signing certificate) | tells Windows / SmartScreen who published the installer | Windows | **Optional, not set up yet.** Without it Windows may show "Windows protected your PC" on the first run of a new download ("More info" → "Run anyway"). |

## The update key (required, one time)

The key pair was generated for you (`tauri signer generate`). The **public key** is already in
`src-tauri/tauri.conf.json`. The **private key** and its password must never be committed:

1. In your repository: *Settings → Secrets and variables → Actions → New repository secret*.
2. `TAURI_SIGNING_PRIVATE_KEY`: the whole text of the private key file.
3. `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`: its password.

(The README of the first release checklist has the exact `gh secret set` commands.) **Keep a backup of the private
key and the password.** If they are lost, installed copies can no longer verify updates from you, and everyone has
to reinstall by hand once; a new key means a new public key in a new release.

## Authenticode signing with the SignPath Foundation (optional, free for open source)

[SignPath Foundation](https://signpath.org/) signs open-source projects for free. It needs a **public** repository
with an OSI-approved licence (MIT is), a README that says what the project does, and releases built by CI.

1. Make the repository public and publish a first release (so the project has a real history and users).
2. Apply at <https://signpath.org/apply> (the SignPath Foundation page): project name, repository URL, licence,
   a short description, and who maintains it. They review it by hand; this can take days to weeks.
3. After approval you get an organisation in SignPath. Create a **project** with the slug `muxbird` and a
   **signing policy** with the slug `release-signing` (release builds only), and connect it to GitHub as the
   trusted build system. Create an API token for CI.
4. In the repository: add the secret `SIGNPATH_API_TOKEN` and the variable `SIGNPATH_ORGANIZATION_ID`
   (*Settings → Secrets and variables → Actions → Variables*).
5. That is all: `.github/workflows/release.yml` already has the steps. They are **skipped while the secret does not
   exist**, and run automatically once it does:
   - the unsigned installer is uploaded, SignPath signs it, and the signed file replaces it;
   - then `scripts/package.ps1 -SkipBuild` makes the update signature **on the signed file** (the update signature
     must be made last, because it covers the exact bytes users download).
   - The checksums in `SHA256SUMS.txt` are of the signed files.

The SignPath steps in the workflow follow SignPath's documented GitHub Action but could not be tested without an
approved account: if the first signed release fails there, read the step's error and the SignPath docs; nothing else
in the release depends on it (set the secret aside to go back to unsigned releases).

## Portable ZIP and winget / Scoop

The portable ZIP contains the same `muxbird.exe` and `mb.exe`; sign them too if you add Authenticode signing
(`scripts/package.ps1` packages whatever is in `src-tauri/target/release`). winget checks the installer's SHA256
from the manifest; Scoop checks the ZIP's.
