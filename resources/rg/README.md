# Bundled ripgrep

Barn uses a pinned ripgrep binary as the Host-owned search backend. Run:

```sh
pnpm ripgrep:fetch
```

for the current platform, or:

```sh
pnpm ripgrep:fetch:win
```

to prepare the Windows x64 package.

The fetched binary lives at `resources/rg/<platform>-<arch>/rg` (or `rg.exe`), is copied to `resources/rg` in the packaged app, and is invoked by absolute path. Barn never depends on a user-controlled `PATH` entry in packaged builds.

Source: https://github.com/BurntSushi/ripgrep/releases/tag/15.2.0
License: MIT / Unlicense, see the upstream release archive.
