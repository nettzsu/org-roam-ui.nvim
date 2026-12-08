-- The editor owns the notes and the index. Only the child process owns sockets.
local M = {}
local root = vim.fs.dirname(vim.fs.dirname(vim.fs.dirname(debug.getinfo(1, "S").source:sub(2))))
local defaults = {
  node = "node",
  port = 0,
  follow = true,
  update_on_save = true,
  sync_theme = false,
  open_on_start = true,
  allow_delete = false,
  katex_macros = {},
  custom_theme = {},
}
local opts = vim.deepcopy(defaults)
local session
local function warn(s)
  vim.notify("org-roam-ui: " .. tostring(s), vim.log.levels.WARN)
end
local function model()
  return require("org-roam-ui.model")
end
function M.setup(user)
  assert(not session, "stop org-roam-ui before reconfiguring")
  user = user or {}
  for k, v in pairs(user) do
    assert(defaults[k] ~= nil and type(v) == type(defaults[k]), "invalid option: " .. k)
    if type(v) == "table" then
      for key, value in pairs(v) do
        assert(
          type(key) == "string" and type(value) == "string",
          k .. " must map strings to strings"
        )
      end
    end
  end
  local o = vim.tbl_extend("force", vim.deepcopy(defaults), vim.deepcopy(user))
  assert(
    o.port >= 0 and o.port <= 65535 and o.port % 1 == 0,
    "port must be an integer from 0 to 65535"
  )
  assert(o.node ~= "", "node must be an executable name or path")
  opts = o
end
function M.url()
  return session and session.url
end
function M.stop()
  local s = session
  if not s then
    return
  end
  session = nil
  if s.group then
    vim.api.nvim_del_augroup_by_id(s.group)
  end
  if s.job then
    pcall(vim.fn.jobstop, s.job)
  end
end
local function send(s, msg)
  if s ~= session then
    return
  end
  local line = vim.json.encode(msg) .. "\n"
  if vim.fn.chansend(s.job, line) == 0 then
    error("helper channel closed")
  end
end
local function emit(s, kind, data)
  send(s, { type = "broadcast", message = { type = kind, data = data } })
end
local palette = {
  bg = { "Normal", "bg", "#22252b" },
  ["bg-alt"] = { "CursorLine", "bg", "#30343c" },
  fg = { "Normal", "fg", "#e5e9f0" },
  ["fg-alt"] = { "Comment", "fg", "#8892a4" },
  red = { "DiagnosticError", "fg", "#e06c75" },
  orange = { "Number", "fg", "#d19a66" },
  yellow = { "DiagnosticWarn", "fg", "#e5c07b" },
  green = { "String", "fg", "#98c379" },
  cyan = { "Special", "fg", "#56b6c2" },
  blue = { "Function", "fg", "#61afef" },
  violet = { "Keyword", "fg", "#c678dd" },
  magenta = { "Statement", "fg", "#d3869b" },
}
local function theme(s)
  local out = {}
  for k, v in pairs(palette) do
    local color = vim.api.nvim_get_hl(0, { name = v[1], link = false })[v[2]]
    out[k] = opts.custom_theme[k] or (color and string.format("#%06x", color)) or v[3]
  end
  emit(s, "theme", vim.tbl_extend("force", out, opts.custom_theme))
end
local function cursor(s, force)
  if not opts.follow or (vim.bo.filetype ~= "org") then
    return
  end
  local id = model().current()
  if type(id) == "string" and (force or s.last ~= id) then
    emit(s, "command", { commandName = "follow", id = id })
    s.last = id
  end
end
-- Serialize reloads: a save during an in-flight load must cause another snapshot.
local function refresh(s)
  if not s.seen then
    return
  end
  if s.loading then
    s.again = true
    return
  end
  s.loading = true
  local function finish(err)
    if s ~= session then
      return
    end
    local ok, why = pcall(function()
      if err then
        error(tostring(err))
      end
      local vars = model().variables()
      vars.katexMacros = vim.tbl_extend("force", vim.empty_dict(), opts.katex_macros)
      emit(s, "variables", vars)
      emit(s, "graphdata", model().graph())
      if opts.sync_theme or next(opts.custom_theme) then
        theme(s)
      end
      cursor(s, true)
    end)
    s.loading = false
    if not ok then
      warn(why)
    end
    if s.again then
      s.again = false
      vim.schedule(function()
        if s == session then
          refresh(s)
        end
      end)
    end
  end
  local ok, why = pcall(model().refresh, finish)
  if not ok then
    finish(why)
  end
end
local function open_browser(url)
  local _, err = vim.ui.open(url)
  if err then
    warn("browser: " .. tostring(err) .. "; use :RoamUIUrl instead")
  end
end
local function event(s, e)
  if e.event == "ready" then
    s.url = assert(e.url)
    if s.open then
      open_browser(s.url)
    end
  elseif e.event == "connect" then
    s.seen = true
    refresh(s)
  elseif e.event == "action" then
    local ok, err = model().action(e.command, e.data, opts)
    if err and not ok then
      warn(err)
    end
  elseif e.event == "request" then
    local ok, body, mime = pcall(function()
      if e.kind == "node" then
        return model().preview(e.value)
      end
      if e.kind == "img" then
        return model().image(e.value)
      end
    end)
    local reply = { type = "response", req = e.req, status = 404, body = "Not found" }
    if not ok then
      warn(body)
      reply.status = 500
      reply.body = "Preview failed"
    elseif type(body) == "string" then
      reply.status = 200
      if e.kind == "img" then
        reply.body = vim.base64.encode(body)
        reply.encoding = "base64"
        reply.mime = mime
      else
        reply.body = body
        reply.mime = "text/plain; charset=utf-8"
      end
    end
    send(s, reply)
  end
end
local function hooks(s)
  local group = vim.api.nvim_create_augroup("OrgRoamUiSession", { clear = true })
  s.group = group
  local function delayed(k, ms, f)
    if s[k] then
      return
    end
    s[k] = true
    vim.defer_fn(function()
      s[k] = false
      if s == session and s.seen then
        local ok, err = pcall(f, s)
        if not ok then
          warn(err)
        end
      end
    end, ms)
  end
  vim.api.nvim_create_autocmd({ "BufEnter", "CursorMoved", "CursorMovedI" }, {
    group = group,
    callback = function()
      if s.seen and opts.follow then
        delayed("cursor_timer", 75, cursor)
      end
    end,
  })
  vim.api.nvim_create_autocmd({ "BufWritePost", "BufFilePost", "User" }, {
    group = group,
    pattern = { "*.org", "OrgRoamUiChanged" },
    callback = function()
      if s.seen and opts.update_on_save then
        delayed("save_timer", 120, refresh)
      end
    end,
  })
  vim.api.nvim_create_autocmd("ColorScheme", {
    group = group,
    callback = function()
      if s.seen and opts.sync_theme then
        theme(s)
      end
    end,
  })
  vim.api.nvim_create_autocmd("VimLeavePre", { group = group, callback = M.stop })
end
function M.start(open)
  if open == nil then
    open = opts.open_on_start
  end
  if session then
    if open then
      if session.url then
        open_browser(session.url)
      else
        session.open = true
      end
    end
    return
  end
  local roam = require("org-roam")
  assert(
    roam.config.directory and roam.config.directory ~= "",
    "call org-roam.setup({directory=...}) first"
  )
  assert(vim.fn.executable(opts.node) == 1, "Node.js not found: " .. opts.node)
  local s = { open = open, partial = "" }
  session = s
  local job = vim.fn.jobstart({ opts.node, root .. "/server/main.cjs", tostring(opts.port) }, {
    on_stdout = function(_, lines)
      if s ~= session or not lines then
        return
      end
      lines[1] = s.partial .. lines[1]
      s.partial = lines[#lines]
      for i = 1, #lines - 1 do
        if lines[i] ~= "" then
          local ok, err = pcall(function()
            event(s, vim.json.decode(lines[i]))
          end)
          if not ok then
            warn(err)
          end
        end
      end
    end,
    on_stderr = function(_, lines)
      if s == session then
        local msg = table.concat(lines, "\n"):gsub("%s+$", "")
        if msg ~= "" then
          warn(msg)
        end
      end
    end,
    on_exit = function(_, code)
      if s == session then
        s.job = nil
        M.stop()
        warn("helper exited (" .. code .. ")")
      end
    end,
  })
  if job <= 0 then
    session = nil
    error("could not start Node.js helper")
  end
  s.job = job
  hooks(s)
end
function M.open()
  M.start(true)
end
local function active()
  return assert(session and session.url and session, "start the graph with :RoamUIOpen first")
end
function M.refresh()
  refresh(active())
end
function M.theme()
  theme(active())
end
function M.follow(value)
  if value == nil then
    value = not opts.follow
  end
  assert(type(value) == "boolean", "follow expects a boolean")
  opts.follow = value
  if value and session and session.seen then
    cursor(session, true)
  end
  return value
end
function M.view(name, id)
  local s = active()
  assert(s.seen, "open the graph in a browser first")
  id = id or model().current()
  assert(type(id) == "string" and id ~= "", "no Roam node at cursor; supply an ID")
  if name == "add" or name == "remove" then
    emit(s, "command", { commandName = "change-local-graph", id = id, manipulation = name })
  else
    assert(name == "zoom" or name == "local", "unknown view")
    emit(s, "command", { commandName = name, id = id })
  end
end
return M
