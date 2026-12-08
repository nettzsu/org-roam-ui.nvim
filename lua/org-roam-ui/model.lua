-- The browser receives a projection of the editor's org-roam index, not a second index.
local M = {}
local uv = vim.uv
local function roam()
  return require("org-roam")
end
local function db()
  return roam().database:internal_sync()
end
local function keys(t)
  local k = vim.tbl_keys(t)
  table.sort(k)
  return k
end

function M.refresh(done)
  return roam().database:load({ force = "scan" }):next(function()
    done()
  end, function(err)
    done(err)
  end)
end

function M.graph()
  local index, result, tags, files = db(), { nodes = {}, links = {}, tags = {} }, {}, {}
  local ids = index:ids()
  table.sort(ids)
  for _, id in ipairs(ids) do
    local n = index:get(id)
    local props = vim.empty_dict()
    if n.origin then
      props.ROAM_ORIGIN = n.origin
    end
    local item = {
      id = id,
      title = n.title,
      file = n.file,
      level = n.level,
      pos = n.range.start.offset + 1,
      olp = {},
      properties = props,
      tags = vim.deepcopy(n.tags),
    }
    table.insert(result.nodes, item)
    files[n.file] = files[n.file] or {}
    table.insert(files[n.file], { node = n, item = item })
    for _, tag in ipairs(n.tags) do
      tags[tag] = true
    end
    for _, target in ipairs(keys(n.linked)) do
      table.insert(result.links, { source = id, target = target, type = "id" })
    end
  end
  for _, rows in pairs(files) do
    table.sort(rows, function(a, b)
      return a.item.pos < b.item.pos
    end)
    local stack = {}
    for _, row in ipairs(rows) do
      while
        #stack > 0
        and (
          stack[#stack].item.level >= row.item.level
          or stack[#stack].node.range.end_.offset <= row.node.range.start.offset
        )
      do
        table.remove(stack)
      end
      for _, ancestor in ipairs(stack) do
        table.insert(row.item.olp, ancestor.item.title)
      end
      table.insert(stack, row)
    end
  end
  result.tags = keys(tags)
  return result
end
local function root()
  return assert(uv.fs_realpath(vim.fs.normalize(roam().config.directory)), "invalid Roam directory")
end
local function text(x, max)
  return type(x) == "string" and #x > 0 and #x <= max and not x:find("%c")
end
local function confined(path)
  if not text(path, 8192) then
    return
  end
  local dir = root()
  local real = uv.fs_realpath(path:sub(1, 1) == "/" and path or vim.fs.joinpath(dir, path))
  if real and vim.startswith(real, dir:gsub("/$", "") .. "/") then
    return real
  end
end
function M.variables()
  local dir, sub = root(), {}
  for name, kind in vim.fs.dir(dir) do
    if kind == "directory" then
      table.insert(sub, vim.fs.joinpath(dir, name))
    end
  end
  table.sort(sub)
  local daily = roam().config.extensions.dailies.directory
  return {
    roamDir = dir,
    dailyDir = vim.fs.normalize(vim.fs.joinpath(dir, daily)),
    subDirs = sub,
    -- These are attachment resolver settings, independent of Org tag inheritance.
    attachDir = vim.fs.joinpath(dir, "data"),
    useInheritance = false,
    katexMacros = vim.empty_dict(),
  }
end
function M.current()
  if vim.bo.filetype ~= "org" then
    return
  end
  local nodes = roam().database:find_nodes_by_file_sync(vim.api.nvim_buf_get_name(0))
  local cur = vim.api.nvim_win_get_cursor(0)
  local offset = vim.api.nvim_buf_get_offset(0, cur[1] - 1) + cur[2]
  local best
  for _, n in ipairs(nodes) do
    if
      n.range.start.offset <= offset
      and offset < n.range.end_.offset
      and (not best or n.level > best.level)
    then
      best = n
    end
  end
  return best and best.id
end
local function lookup(id)
  return text(id, 1024) and db():get(id) or nil
end
local function regular(path)
  local s = path and uv.fs_stat(path)
  return s and s.type == "file" and s
end
local function read(path, limit)
  local s = regular(path)
  if not s or s.size > limit then
    return
  end
  local f = io.open(path, "rb")
  if not f then
    return
  end
  local bytes = f:read(limit + 1)
  f:close()
  if not bytes and s.size == 0 then
    return ""
  end
  if bytes and #bytes <= limit then
    return bytes
  end
end
function M.preview(id)
  local n = lookup(id)
  if not n then
    return
  end
  local body = read(confined(n.file), 8 * 1024 * 1024)
  if not body or n.level == 0 then
    return body
  end
  -- The parser's byte offsets count LF separators, including for DOS files.
  return body:gsub("\r\n", "\n"):sub(n.range.start.offset + 1, n.range.end_.offset)
end
local images = {
  png = "image/png",
  jpg = "image/jpeg",
  jpeg = "image/jpeg",
  webp = "image/webp",
  gif = "image/gif",
  avif = "image/avif",
}
function M.image(path)
  local real = confined(path)
  local mime = real and images[real:lower():match("%.(%w+)$")]
  if mime then
    return read(real, 8 * 1024 * 1024), mime
  end
end
local fields = {
  open = { id = true },
  create = { id = true, title = true, ref = true },
  delete = {
    id = true,
    file = true,
  },
}
local function changed()
  vim.api.nvim_exec_autocmds("User", { pattern = "OrgRoamUiChanged" })
end
function M.action(command, data, opts)
  local allowed = fields[command]
  if not allowed or type(data) ~= "table" or not text(data.id, 1024) then
    return false, "invalid action"
  end
  for k in pairs(data) do
    if not allowed[k] then
      return false, "unexpected action field"
    end
  end
  local n = lookup(data.id)
  if command == "create" then
    if
      n
      or #data.id > 128
      or not data.id:match("^[%w_][%w_.:-]*$")
      or not text(data.title, 512)
      or (data.ref ~= nil and not text(data.ref, 512))
    then
      return false, "invalid or existing node"
    end
    local file = vim.fs.joinpath(root(), "node-" .. vim.fn.sha256(data.id) .. ".org")
    local fd, err = uv.fs_open(file, "wx", 384)
    if not fd then
      return false, err
    end
    local body = ":PROPERTIES:\n:ID: "
      .. data.id
      .. "\n"
      .. (data.ref and ":ROAM_REFS: " .. data.ref .. "\n" or "")
      .. ":END:\n#+title: "
      .. data.title
      .. "\n"
    local size, why = uv.fs_write(fd, body, 0)
    local closed = uv.fs_close(fd)
    if size ~= #body or not closed then
      uv.fs_unlink(file)
      return false, why or "incomplete write"
    end
    changed()
    return true
  end
  local path = n and confined(n.file)
  if not regular(path) then
    return false, "unknown or unavailable node"
  end
  if command == "open" then
    local ok, err = pcall(function()
      vim.cmd.edit({ args = { vim.fn.fnameescape(path) }, mods = { silent = true } })
      vim.api.nvim_win_set_cursor(0, { n.range.start.row + 1, n.range.start.column })
    end)
    return ok, err
  end
  if not opts or opts.allow_delete ~= true then
    return false, "deletion is disabled"
  end
  if n.level ~= 0 or (data.file ~= nil and data.file ~= n.file) or path ~= n.file then
    return false, "not the indexed file node"
  end
  local buf = vim.fn.bufnr(path)
  if buf ~= -1 and vim.bo[buf].modified then
    return false, "unsaved changes"
  end
  local body = read(path, 8 * 1024 * 1024)
  if not body then
    return false, "file unavailable"
  end
  -- Inspect the disk drawer, not OrgFile:get_property (it prefers a loaded buffer).
  local disk_id, in_drawer
  for line in (body .. "\n"):gmatch("([^\n]*)\n") do
    line = vim.trim(line)
    if line:match("^%*+%s") then
      break
    end
    if line:upper() == ":PROPERTIES:" then
      in_drawer = true
    elseif in_drawer and line:upper() == ":END:" then
      break
    elseif in_drawer and line:upper():match("^:ID:%s") then
      disk_id = vim.trim(line:sub(5))
    end
  end
  if disk_id ~= n.id then
    return false, "file ID changed; refresh the graph"
  end
  if vim.fn.confirm("Delete entire Roam file?\n" .. path, "&Delete\n&Cancel", 2) ~= 1 then
    return false, "cancelled"
  end
  if
    confined(path) ~= path
    or read(path, 8 * 1024 * 1024) ~= body
    or (buf ~= -1 and vim.bo[buf].modified)
  then
    return false, "file changed during confirmation"
  end
  local ok, err = uv.fs_unlink(path)
  if not ok then
    return false, err
  end
  if buf ~= -1 then
    vim.api.nvim_buf_delete(buf, { force = false })
  end
  changed()
  return true
end
return M
