-- Run from the project root: nvim --clean --headless -l tests/editor.lua
vim.opt.runtimepath:prepend(vim.fn.getcwd())
local ok, ui = pcall(require, "org-roam-ui")
assert(ok, "the editor module must be loadable without starting Node or configuring Roam")
assert(ui.url() == nil, "loading should not start a server")
for _, opts in ipairs({
  { port = -1 },
  { port = 65536 },
  { port = 1.5 },
  { port = "3000" },
  { follow = "true" },
  { allow_delete = "yes" },
  { node = "" },
  { typo = true },
}) do
  assert(not pcall(ui.setup, opts), "accepted invalid configuration: " .. vim.inspect(opts))
end
ui.setup({ port = 0, open_on_start = false })
vim.cmd.runtime("plugin/org-roam-ui.lua")
for _, suffix in ipairs({
  "Open",
  "Start",
  "Stop",
  "Url",
  "Refresh",
  "Follow",
  "Theme",
  "Zoom",
  "Local",
  "Add",
  "Remove",
}) do
  assert(vim.fn.exists(":RoamUI" .. suffix) == 2, "missing RoamUI" .. suffix)
end
ui.stop()
ui.stop()
print("editor: OK")
