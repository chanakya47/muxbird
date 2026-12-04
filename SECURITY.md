# Security

## Reporting a vulnerability

Please **don't** open a public issue for a security problem.

Report it privately through GitHub: on the repository's **Security** tab, choose **Report a vulnerability**
(a private security advisory). Include what you found, how to reproduce it, and which version you used
(`mb diagnostics` prints it).

You'll get an answer as soon as possible. Once a fix is released, the advisory is published with credit to you,
unless you'd rather stay anonymous.

## Supported versions

Only the latest release gets security fixes.

## Design notes

- Web pages in the built-in browser can't call any Muxbird command: every app command is granted to the main
  window only.
- The `mb` command-line tool talks to the app over a local named pipe. Only the Windows user that runs Muxbird can
  connect (the pipe's access list names that user alone), remote clients are refused, and the app checks the shape
  and size of every request it receives.
- The app's web view has a strict content-security policy (own files only; no remote scripts, no frames).
- Links open only as http, https, mailto or tel; `file:` links, programs and scripts are refused.
- Prompts passed to `mb spawn` are quoted so they can't run commands or press keys in the pane.
- Updates are checked against a signing key built into the app; a download whose signature doesn't match is
  refused and nothing is installed. An update installs only after you click it.
- The phone-alert topic is a secret: it is only sent in the request to your ntfy server, never written to logs or to
  the diagnostics report. `mb diagnostics` replaces your user folder and name with `<user>`.
- Muxbird changes other programs' settings only after you click to allow it, with a backup first.
- Released programs are built by GitHub Actions from the tagged source, with third-party actions pinned to commit
  hashes. `SHA256SUMS.txt` lists the checksum of every file.
- Muxbird has no telemetry and collects no data. See [PRIVACY.md](PRIVACY.md).
