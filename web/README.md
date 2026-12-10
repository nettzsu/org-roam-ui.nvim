# Browser frontend

`out/` is the ready-to-serve browser application. No npm install, Next.js
server, build step or external CDN is needed to run it with the Neovim helper.
The upstream React interface, graph renderers, note parser, fonts, sidebar and
settings are shipped, not a replacement demo.

## Reproduce the shipped export

Requires Git, Node.js (18+), and the upstream Git repository containing commit
`2894dcbf56d2eca8d3cae2b1ae183f51724b5db6`. From this directory:

```sh
git clone https://github.com/org-roam/org-roam-ui.git ../../org-roam-ui
node build.cjs
node --test ../tests/web.test.cjs
```

Set `ORG_ROAM_UI_UPSTREAM` to use a different local clone. The script reads
the pinned Git blobs regardless of the checked-out branch or working tree.
It replaces `out/` and fails if a patch no longer matches. It does **not**
compile arbitrary TypeScript changes. For changes to upstream components,
update both the source and the guarded export adaptation. The historical Next
manifest and lockfiles are included for source development; `build:next` is
not the release build.

`util/bridge.js` is shared verbatim by the source and shipped page. Notes and
local images use same-origin GET requests; the socket uses `/ws` on the page's
host and port. External note images, the note-caching Workbox service worker,
the obsolete Next file-reader API, and unused VR startup imports are excluded.
2D and 3D remain available in Settings. For an optional end-to-end test, run
`electron ../tests/web-browser.cjs` with a working graphical backend.

## Verify the upstream export from editable source

The upstream [source revision](https://github.com/org-roam/org-roam-ui/tree/895ee32c52c10deb168d19c54b8c4146f1aa854e) is the parent of the [build commit](https://github.com/org-roam/org-roam-ui/commit/5ac74960231db0bf7783c2ba7a19a60f582e91ab). The build commit and the revision pinned in `build.cjs` have the same `out/` Git tree: `5392251aff3f2630a7afb54dd5536bb2f3a1b040`.

To rebuild the base frontend independently, use a **disposable** checkout of the upstream repository with Node 16.18.0 and Yarn Classic 1.22.19 (the versions used for verification):

```sh
git checkout --detach 895ee32c52c10deb168d19c54b8c4146f1aa854e
# Discard the old generated export in this disposable checkout only.
rm -rf out
yarn install --frozen-lockfile
yarn run build
yarn run export
```

For Git dependencies, the upstream `.github/workflows/cd.yml` uses HTTPS instead of SSH. Use `yarn.lock` here, not `npm ci`: the two historical lockfiles differ.

Next.js generates a new ID in `build/BUILD_ID`. During verification, 84 of the 88 upstream output files already matched at their original paths. Substituting the historical ID `6Q3_SCUKl8zGqWimdcq8f` for the newly generated ID in output paths and file contents made **all 88 files** identical, with no other normalization. Applying this port's `build.cjs` transformations to that independently rebuilt Git tree produced **all 86 files** in the port's `web/out/` byte-for-byte, including the third-party notices. This is a source-provenance check of the shipped assets, not a claim that the port normally builds the TSX files directly.

## Origin and license

Based on **org-roam-ui** by Kirill Rogovoy, Thomas F. K. Jorna and contributors
(https://github.com/org-roam/org-roam-ui). The upstream GNU General Public
License version 3 is reproduced in `LICENSE` and at the repository root.
The vendored sources and prebuilt export have been modified for Neovim in this
port (December 2026). Third-party libraries and fonts retain their own licenses.

See [the frontend notices](public/THIRD-PARTY-NOTICES.txt) for package notices,
icon artwork credits, and the KaTeX fonts' reserved names and OFL text. The
build copies the same file into `out/`; keep it with redistributed exports.
The package inventory includes dependencies from both historical lockfiles,
including tools not necessarily present in the browser bundle. The Node helper's
separate `ws` dependency carries its own `server/vendor/ws/LICENSE`.