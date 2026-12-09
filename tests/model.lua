-- From this checkout: nvim -u NONE -i NONE --headless -l tests/model.lua
-- ORGMODE_PATH / ORG_ROAM_PATH override the sibling checkouts; an installed
-- Org tree-sitter parser is required. Never install anything or open real notes.
local api, uv = vim.api, vim.uv
local plugin =
  vim.fs.dirname(vim.fs.dirname(vim.fn.fnamemodify(debug.getinfo(1, "S").source:sub(2), ":p")))
local siblings = vim.fs.dirname(plugin)
for _, path in ipairs({
  vim.env.ORGMODE_PATH or siblings .. "/orgmode",
  vim.env.ORG_ROAM_PATH or siblings .. "/org-roam.nvim",
  plugin,
}) do
  assert(uv.fs_stat(path), "missing checkout " .. path)
  vim.opt.runtimepath:prepend(path)
end
assert(
  vim.treesitter.language.add("org"),
  "install the Org tree-sitter parser before running these tests"
)
local tmp = assert(
  uv.fs_mkdtemp((vim.env.TMPDIR or vim.fs.dirname(vim.fn.tempname())) .. "/roam-ui-model-XXXXXX")
)
local root = tmp .. "/notes"
local function eq(actual, expected)
  assert(
    vim.deep_equal(actual, expected),
    "expected " .. vim.inspect(expected) .. ", got " .. vim.inspect(actual)
  )
end
local function write(path, data)
  local f = assert(io.open(path, "wb"))
  assert(f:write(data))
  assert(f:close())
end
local count = 0
local function check(name, f)
  f()
  count = count + 1
  print("ok - " .. name)
end
local function suite()
  for _, name in ipairs({ "DATA", "STATE", "CACHE" }) do
    vim.env["XDG_" .. name .. "_HOME"] = tmp
  end
  vim.o.swapfile = false
  vim.o.undofile = false
  vim.fn.mkdir(root, "p")
  require("orgmode").setup({
    org_agenda_files = { root .. "/**/*.org" },
    org_default_notes_file = root .. "/inbox.org",
  })
  local roam = require("org-roam")
  local ready = false
  api.nvim_create_autocmd("User", {
    pattern = "OrgRoamInitialized",
    once = true,
    callback = function()
      ready = true
    end,
  })
  roam.setup({ directory = root, database = { persist = false, path = tmp .. "/cache.db" } })
  assert(
    vim.wait(4000, function()
      return ready
    end),
    "roam initialization timed out"
  )
  local model = require("org-roam-ui.model")
  local function refresh()
    local called, err = false, nil
    model.refresh(function(e)
      called, err = true, e
    end)
    assert(
      vim.wait(3000, function()
        return called
      end),
      "refresh timed out"
    )
    assert(not err, err)
  end
  check("empty database encodes three JSON arrays", function()
    refresh()
    local graph = vim.json.decode(vim.json.encode(model.graph()))
    eq(graph, { nodes = {}, links = {}, tags = {} })
    for _, list in pairs(graph) do
      assert(vim.islist(list))
    end
  end)
  local note = root .. "/book with space.org"
  local body =
    ":PROPERTIES:\n:ID: book\n:END:\n#+title: Book\n#+filetags: :reading:\n* Part :part:\n:PROPERTIES:\n:ID: part\n:END:\n[[id:missing]] [[id:book]]\n** Child\n:PROPERTIES:\n:ID: child\n:END:\nchild body\n* Other\nother body\n"
  write(note, body)
  refresh()
  check("index includes tags, outline hierarchy and dangling ID links", function()
    local g = model.graph()
    eq(#g.nodes, 3)
    eq(g.tags, { "part", "reading" })
    eq(g.nodes[2].id, "child")
    eq(g.nodes[2].olp, { "Book", "Part" })
    eq(g.links, {
      { source = "part", target = "book", type = "id" },
      {
        source = "part",
        target = "missing",
        type = "id",
      },
    })
  end)
  check("variables expose configured root and dailies", function()
    local v = model.variables()
    eq(v.roamDir, root)
    eq(v.dailyDir, root .. "/daily")
    assert(vim.islist(v.subDirs))
    eq(v.useInheritance, false)
  end)
  check("preview and follow distinguish file, subtree, and next sibling", function()
    eq(model.preview("book"), body)
    eq(model.preview("missing"), nil)
    local part = model.preview("part")
    assert(part:match("^%* Part") and part:find("child body") and not part:find("other body"))
    vim.cmd.edit(note)
    vim.bo.filetype = "org"
    for row, id in pairs({ [1] = "book", [10] = "part", [15] = "child", [17] = "book" }) do
      api.nvim_win_set_cursor(0, { row, 0 })
      eq(model.current(), id)
    end
  end)
  check("image serves binary raster files but not outside symlinks or arbitrary files", function()
    local data = "\137PNG\r\n\26\n\0test"
    write(root .. "/pic.PNG", data)
    local bytes, mime = model.image(root .. "/pic.PNG")
    eq(bytes, data)
    eq(mime, "image/png")
    write(tmp .. "/secret.png", data)
    assert(uv.fs_symlink(tmp .. "/secret.png", root .. "/alias.png"))
    for _, path in ipairs({
      root .. "/alias.png",
      root .. "/../secret.png",
      note,
      root,
      "bad\0.png",
    }) do
      eq(model.image(path), nil)
    end
  end)
  check("actions resolve known IDs; delete is opt-in and editor-confirmed", function()
    assert(model.action("open", { id = "part" }, {}))
    eq(api.nvim_win_get_cursor(0)[1], 6)
    for _, data in ipairs({
      {},
      { id = {} },
      { id = "missing" },
      {
        id = "book",
        file = tmp .. "/secret.png",
      },
    }) do
      assert(not model.action("open", data, {}))
    end
    assert(not model.action("delete", { id = "book" }, {}))
    assert(not model.action("delete", { id = "part" }, { allow_delete = true }))
    assert(
      not model.action(
        "delete",
        { id = "book", file = tmp .. "/secret.png" },
        { allow_delete = true }
      )
    )
    local confirm = vim.fn.confirm
    local answer, prompts = 2, 0
    vim.fn.confirm = function(_, _, default)
      eq(default, 2)
      prompts = prompts + 1
      return answer
    end
    assert(not model.action("delete", { id = "book", file = note }, { allow_delete = true }))
    assert(uv.fs_stat(note))
    eq(prompts, 1)
    answer = 1
    write(note, body:gsub(":ID: book", ":ID: replacement"))
    assert(not model.action("delete", { id = "book", file = note }, { allow_delete = true }))
    assert(uv.fs_stat(note))
    write(note, body)
    vim.bo.modified = true
    assert(not model.action("delete", { id = "book", file = note }, { allow_delete = true }))
    vim.bo.modified = false
    assert(model.action("delete", { id = "book", file = note }, { allow_delete = true }))
    eq(uv.fs_stat(note), nil)
    eq(prompts, 2)
    vim.fn.confirm = confirm
    refresh()
    eq(#model.graph().nodes, 0)
  end)
  check("create preserves a missing link ID and refuses collisions and injected records", function()
    for _, data in ipairs({
      { id = "../escape", title = "Bad" },
      { id = "bad", title = "X\n:END:" },
      { id = "bad", title = 42 },
    }) do
      assert(not model.action("create", data, {}))
    end
    assert(model.action("create", { id = "missing", title = "New title" }, {}))
    refresh()
    local n = model.graph().nodes[1]
    eq(n.id, "missing")
    eq(n.title, "New title")
    assert(uv.fs_stat(n.file))
    assert(not model.action("create", { id = "missing", title = "Replacement" }, {}))
    eq(model.graph().nodes[1].title, "New title")
  end)
end
local ok, err = xpcall(suite, debug.traceback)
vim.fn.delete(tmp, "rf")
if not ok then
  error(err)
end
print(("passed %d model tests"):format(count))
