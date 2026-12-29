-- Load from Rex init.lua with dofile("/path/to/tq.lua").setup()
local M = {}

function M.setup(opts)
  opts = opts or {}
  rex.action{
    name = "tq_capture",
    title = "Quick Capture",
    category = "Tasks",
    keywords = "tq add task note inbox",
    args = { text = "string?" },
    run = function(ctx, args)
      if ctx.server ~= nil or not ctx.block_id or not ctx.session_id then
        error("Quick Capture needs a local Rex terminal.", 0)
      end
      local info = rex.block.call("com.superlogical.terminal", "process", { block_id = ctx.block_id })
      local cwd = info and info.foreground and info.foreground.cwd
      if not cwd or cwd == "" then error("Cannot determine the terminal folder.", 0) end
      local text = args.text
      if not text then
        local reason
        text, reason = rex.ui.input{
          title = "New task · " .. (cwd:match("([^/]+)$") or cwd),
          placeholder = "What do you want to remember?"
        }
        if not text then
          if reason == "cancelled" then return end
          error("Capture unavailable: " .. tostring(reason), 0)
        end
      end
      if not text:match("%S") then return end
      local path = opts.path or "/opt/homebrew/bin:/usr/local/bin"
      local inherited_path = os.getenv("PATH")
      if inherited_path and inherited_path ~= "" then path = path .. ":" .. inherited_path end
      if not path:match("/usr/bin") then path = path .. ":/usr/bin:/bin:/usr/sbin:/sbin" end
      local result, err = rex.exec({
        opts.node or "/opt/homebrew/bin/node",
        opts.bin or "/opt/homebrew/bin/tq",
        "capture", text
      }, {
        cwd = cwd, timeout = 10,
        env = { PATH = path, REX_SESSION = ctx.session_id, REX_BLOCK = ctx.block_id }
      })
      if not result or not result.ok then
        error("Task not saved: " .. tostring(result and result.stderr or err), 0)
      end
      return rex.json.decode(result.stdout).id
    end,
  }
  rex.bind(opts.key or "cmd+shift+j", "tq_capture")
end
return M
