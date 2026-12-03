# OfficeCLI runtime

Barn Desktop bundles a pinned, checksum-verified OfficeCLI binary as an
`extraResources` executable. The binary is not committed to the repository.

- Version: `1.0.163`
- Source: <https://github.com/iOfficeAI/OfficeCLI>
- License: Apache-2.0

Fetch it for the current host with:

```bash
pnpm officecli:fetch
```

Fetch the Windows x64 build with:

```bash
pnpm officecli:fetch:win
```

Runtime configuration sets `OFFICECLI_SKIP_UPDATE=1` and
`OFFICECLI_NO_AUTO_RESIDENT=1`. Barn upgrades OfficeCLI only by shipping a new
pinned version and rerunning the regression suite.
