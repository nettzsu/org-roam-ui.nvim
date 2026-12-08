if vim.g.loaded_org_roam_ui_nvim then
  return
end
vim.g.loaded_org_roam_ui_nvim = true
local function api()
  return require("org-roam-ui")
end
local function cmd(name, fn, nargs, desc)
  vim.api.nvim_create_user_command("RoamUI" .. name, fn, { nargs = nargs or 0, desc = desc })
end
cmd("Open", function()
  api().open()
end, 0, "Start the graph and open the browser")
cmd("Start", function()
  api().start()
end, 0, "Start the graph with configured browser behavior")
cmd("Stop", function()
  api().stop()
end, 0, "Stop the graph server")
cmd("Url", function()
  print(api().url() or "Graph not running or not ready")
end, 0, "Print the private graph URL")
cmd("Refresh", function()
  api().refresh()
end, 0, "Refresh the graph from the Roam index")
cmd("Theme", function()
  api().theme()
end, 0, "Send Neovim colors to the graph")
cmd("Follow", function()
  print("Graph follow: " .. (api().follow() and "on" or "off"))
end, 0, "Toggle following the editor cursor")
for _, name in ipairs({ "Zoom", "Local", "Add", "Remove" }) do
  cmd(name, function(o)
    api().view(name:lower(), o.fargs[1])
  end, "?", "Graph: " .. name .. " [node ID]")
end
