# @t3tools/visual-capture

Captures rendered-UI evidence for a git SHA and writes it to `<git-common-dir>/t3-visual/` (content-addressed `blobs/` plus `bundles/<sha>.json`), where the server's EvidenceStore reads it. Next app-router repos with webpack dev servers are supported; the Vite wrapper and plugin exist but are unproven on a real repo.

```sh
t3-evidence capture --repo . --sha HEAD --changed-from origin/main      # routes found by the import-graph resolver
t3-evidence capture --repo . --sha <base> --changed-files files.txt --routes-from <head>   # base side: same routes as head
t3-evidence capture --repo . --sha HEAD --routes routes.txt --env APP_ENV=development
t3-evidence routes  --repo . --sha HEAD --changed-from origin/main      # list routes only
t3-evidence status  --sha HEAD
t3-evidence hook install
```

Run from the package with `node src/cli.ts <command>`. Dev servers use ports 4110-4129. Base and head must use the same bundler; each bundle records it in `build`.

The commit-msg hook warns when staged `.tsx`, `.jsx` or `.css` changes have no `UI:` trailer (also `UI-Why:`, `UI-Surface:`). Set `T3_VISUAL_REQUIRE_CAPTION=1` to block instead. `hook install` writes only to the default `.git/hooks/commit-msg`; when `core.hooksPath` is set (husky and similar) or another commit-msg hook exists, it changes nothing, prints the check to paste into your own hook, and exits 2.

Capture runs in a detached worktree it owns under `<git-common-dir>/t3-visual/worktrees/`, never in your checkout. `--worktree <path>` is honored only when that checkout is clean.

## t3.json

```json
{
  "actions": [
    {
      "name": "Visual evidence: install hook",
      "command": "pnpm --filter @t3tools/visual-capture t3-evidence hook install --repo .",
      "icon": "configure",
      "runOnWorktreeCreate": true,
      "async": true
    },
    {
      "name": "Visual evidence: capture",
      "command": "pnpm --filter @t3tools/visual-capture t3-evidence capture --repo . --sha HEAD --changed-from origin/main",
      "icon": "test"
    }
  ]
}
```

## verify-twenty adapter

`t3-evidence capture --adapter verify-twenty --repo <crm checkout> --sha <sha> --journeys <ids|all>` launches the crm verify-twenty harness at `<sha>`, drives the journeys, and stores one EvidenceBundle.

Journeys are read from `.cursor/skills/verify-twenty/features/journeys`. Add more folders with `VD_EXTRA_JOURNEY_DIRS` (path-delimiter separated, relative to the crm checkout).

- The front build gets the source-stamp plugin through an untracked `vd.vite.config.ts` and an `npx` shim, so no tracked crm file changes.
- A `NODE_OPTIONS` preload records the element index and requests at every step screenshot, and keeps server ports inside `--port-range` (default 4130-4149).
- Run it on a node that has docker and the harness prerequisites. A failing journey still produces a bundle with its steps up to the failure.

## Stable captures

Before each screenshot the capture freezes motion (zero-duration animations and transitions, finished or cancelled Web Animations, paused media, hidden framework dev overlays, no caret) and waits for fonts, image decoding, network idle and two animation frames. It then takes the screenshot twice, 400 ms apart. Cells that differ between the two shots are stored on the step as optional `volatileRects`, and the server ignores them when diffing. Set `VD_STORE_ROOT` to write bundles and blobs to a scratch store instead of `<git-common-dir>/t3-visual`.
