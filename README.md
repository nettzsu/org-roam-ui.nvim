# org-roam-ui.nvim

[![Neovim 0.11+](https://img.shields.io/badge/Neovim-0.11%2B-57A143)](https://neovim.io) [![License: GPLv3](https://img.shields.io/badge/license-GPLv3-blue)](LICENSE)

Browser graph for [org-roam.nvim](https://github.com/chipsenkbeil/org-roam.nvim), using the [org-roam-ui](https://github.com/org-roam/org-roam-ui) frontend. Neovim owns the graph index and opens notes; a Node.js child serves the interface on loopback. Emacs, SQLite, a global npm install and a separate daemon are not needed.

## Installation

Start with Neovim 0.11+, a configured [orgmode](https://github.com/nvim-orgmode/orgmode) and [org-roam.nvim](https://github.com/chipsenkbeil/org-roam.nvim), and the Org Tree-sitter parser. The UI also needs Node.js. The browser assets ship with the plugin: no `npm install` or frontend build is required.

### lazy.nvim

Add this entry to your [lazy.nvim](https://github.com/folke/lazy.nvim) plugin list. With `node` on your `PATH`, restart Neovim and run `:RoamUIOpen`.

```lua
{
  'nettzsu/org-roam-ui.nvim',
  dependencies = { 'chipsenkbeil/org-roam.nvim' },
  lazy = false,
},
```

### Nix / Home Manager

Add the UI to your existing Neovim configuration as a custom package pinned to a Git commit. Keep your existing Org plugins and parser; this example adds only the UI and Node.js.

```nix
{ pkgs, ... }:
let
  org-roam-ui-nvim = pkgs.vimUtils.buildVimPlugin {
    pname = "org-roam-ui.nvim";
    version = "unstable-d5d8e46";
    src = builtins.fetchGit {
      url = "https://github.com/nettzsu/org-roam-ui.nvim.git";
      ref = "main";
      rev = "d5d8e460eba2c37762d0a6738976af4cbae26c37";
    };
    dependencies = [ pkgs.vimPlugins.org-roam-nvim ];
  };
in
{
  programs.neovim.plugins = [ org-roam-ui-nvim ];
  programs.neovim.extraPackages = [ pkgs.nodejs ];
}
```

If you previously added this checkout to `runtimepath` manually, remove that line when switching to a managed installation. After applying your configuration, start a new Neovim session and run `:RoamUIOpen`.

## Try it

1. Open a Roam note with an `:ID:`. In another note insert an `id:` link to it and save.
2. Run `:RoamUIOpen`. The graph should contain both nodes and an edge. A plain `.org` file without any Roam IDs need not appear.
3. Open a note's context menu in the graph to view it in Neovim. Edit its title and save: the graph should update. `:RoamUIRefresh` triggers a rescan if files were changed outside Neovim.
4. Run `:RoamUIStop` when finished. Closing the browser tab alone does not stop the child; exiting Neovim does.

| Command | Action |
|---|---|
| `:RoamUIOpen`, `:RoamUIStart` | Open the browser; `Start` respects `open_on_start` |
| `:RoamUIUrl` | Show the private launch URL (e.g. to open it yourself) |
| `:RoamUIRefresh`, `:RoamUITheme` | Rescan the index or resend editor colors |
| `:RoamUIFollow` | Toggle following the note under the cursor |
| `:RoamUIZoom [ID]`, `:RoamUILocal [ID]` | Zoom to the node or show its neighborhood |
| `:RoamUIAdd [ID]`, `:RoamUIRemove [ID]` | Add/remove a node from the local **view**, not the filesystem |
| `:RoamUIStop` | Stop the server and disconnect clients |

```lua
require('org-roam-ui').setup({
  node = 'node',
  -- 0 picks a free port; use a fixed port for stable browser preferences.
  port = 0,
  open_on_start = true,
  follow = true,
  update_on_save = true,

  -- Keep the browser palette; use :RoamUITheme to import editor colors once.
  sync_theme = false,
  allow_delete = false,
  katex_macros = {},
  custom_theme = {},
})
```

Keep the launch URL private. Do not expose this service through a reverse proxy or forward it to other users. The browser can read the notes presented in the graph and ask Neovim to open a node. Stop the service before changing setup options. Org-roam uses a saved-file index; live refresh is on save, not on every keystroke.

## Tests

Run in the project root. Runtime dependencies are shipped; no `npm install` is needed to run the plugin.

```sh
nvim --clean --headless -l tests/editor.lua
nvim -u NONE -i NONE --headless -l tests/model.lua
node --test tests/server*.test.cjs tests/web.test.cjs tests/e2e.test.cjs
```

For a real browser check, run `FIREFOX=/path/to/firefox node tests/browser-smoke.cjs`. This launches Firefox with a disposable profile, verifies the graph canvas is painted and clicks a node to check its sidebar preview.

The model and editor-to-browser integration tests use temporary Org notes. The model test uses the sibling checkouts `../orgmode` and `../org-roam.nvim`. The integration test prefers the installed Home Manager plugins (`site/pack/hm/start`) and falls back to the sibling checkouts. Override these paths with `ORGMODE_PATH` and `ORG_ROAM_PATH`. Use the Org parser built for the same orgmode version; mismatched highlight queries can prevent Neovim from opening notes. For the integration test set `ORG_PARSER_PATH` if the compiled parser is not under `~/.config/nvim/parser/org.so`.

Upstream projects used here: [org-roam/org-roam-ui](https://github.com/org-roam/org-roam-ui) at [`2894dcb`](https://github.com/org-roam/org-roam-ui/commit/2894dcbf56d2eca8d3cae2b1ae183f51724b5db6), and the Neovim API from [chipsenkbeil/org-roam.nvim](https://github.com/chipsenkbeil/org-roam.nvim) at [`aa41b86`](https://github.com/chipsenkbeil/org-roam.nvim/commit/aa41b86138d337c485b6cdcffa4b45a61d23edf1). See LICENSE and the vendor notices for redistribution terms.
