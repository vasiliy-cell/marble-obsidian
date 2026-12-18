# CLIENT-252 (historical note, live-testing report 2026-09-11): this file
# used to eagerly `from marble_server.app import app`, pulling in the entire
# FastAPI app graph (ai_router, sources_router, the anthropic SDK, ...) just
# because importing the now-deleted `mcp_tool_server.py` transitively ran
# this file first (how Python package imports work), adding ~1 full second
# of pure import cost (`python -X importtime`) before that MCP server could
# even start reading stdin -- slow enough that claude-cli dispatched the
# model's first turn before the server finished registering its tools, so
# the model had no real tool to call and narrated one instead. BACKEND-031
# (2026-12-12) removed `mcp_tool_server.py` and the whole MCP mechanism
# entirely, so this specific race no longer exists -- left empty regardless,
# since nothing needs the `app` re-export: every real caller (uvicorn's own
# `marble_server.app:app` target string, every test's `from marble_server.app
# import app`) already imports the `app` submodule directly, never
# `marble_server.app` via this file.
