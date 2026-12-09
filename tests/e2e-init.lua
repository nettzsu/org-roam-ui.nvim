-- Only run with tests/e2e.test.cjs and a fresh scratch directory.
local t = assert(vim.env.ORUI_E2E_TMP)
local plugin = vim.fn.getcwd()
for _, p in ipairs({
  vim.env.ORGMODE_PATH or "../orgmode",
  vim.env.ORG_ROAM_PATH or "../org-roam.nvim",
  plugin,
}) do
  vim.opt.rtp:prepend(vim.fn.fnamemodify(p, ":p"))
end
assert(vim.treesitter.language.add("org"))
local root = t .. "/notes"
require("orgmode").setup({
  org_agenda_files = { root .. "/**/*.org" },
  org_default_notes_file = root .. "/inbox.org",
})
vim.api.nvim_create_autocmd("User", {
  pattern = "OrgRoamInitialized",
  once = true,
  callback = function()
    vim.schedule(function()
      require("org-roam-ui").setup({ open_on_start = false })
      vim.cmd.RoamUIStart()
      assert(
        vim.wait(10000, function()
          return require("org-roam-ui").url() ~= nil
        end),
        "helper not ready"
      )
      vim.fn.writefile({ require("org-roam-ui").url() }, t .. "/url")
    end)
  end,
})
require("org-roam").setup({ directory = root, database = { persist = false, path = t .. "/db" } })
