# Muxbird Scoop bucket

This folder is a [Scoop](https://scoop.sh) bucket. After a release, `scripts/make-manifests.ps1` writes
`muxbird.json` here (version + the portable ZIP's checksum); commit that file.

```powershell
scoop bucket add muxbird https://github.com/007shreehari/muxbird
scoop install muxbird
```

It installs the portable build: its data lives in Scoop's persisted `data` folder, so updates keep your settings.
`scoop update muxbird` updates it.
