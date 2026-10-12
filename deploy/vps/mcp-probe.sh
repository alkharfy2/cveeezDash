#!/bin/bash
# Live health probe for the two MCP servers. Runs ON the VPS so the bearer
# tokens never leave it, and prints only counts, shapes and timings — never
# document contents.
#
#   Get-Content deploy\vps\mcp-probe.sh -Raw | ForEach-Object { $_ -replace "`r`n","`n" } | ssh -i ~/.ssh/mazboot_waha root@169.58.4.4 'bash -s'

set -uo pipefail
cd /opt/cveeez-dash
tok() { grep -E "^$1=" .env | head -1 | cut -d= -f2- | sed 's/^"//; s/"$//'; }
export ADMIN_T="$(tok MCP_ADMIN_TOKEN)" VIEWER_T="$(tok MCP_VIEWER_TOKEN)"
echo "admin token set: $([ -n "$ADMIN_T" ] && echo yes len=${#ADMIN_T} || echo NO)"
echo "viewer token set: $([ -n "$VIEWER_T" ] && echo yes len=${#VIEWER_T} || echo NO)"
python3 - <<'PY'
import json, os, time, urllib.request, urllib.error
BASE = "https://dash.cveeez.net/api/mcp-%s/mcp"
def rpc(role, method, params=None, rid=1):
    tok = os.environ["ADMIN_T" if role == "admin" else "VIEWER_T"]
    body = json.dumps({"jsonrpc": "2.0", "id": rid, "method": method, "params": params or {}}).encode()
    req = urllib.request.Request(BASE % role, data=body, method="POST", headers={
        "Authorization": "Bearer " + tok, "Content-Type": "application/json",
        "Accept": "application/json, text/event-stream"})
    t = time.time()
    try:
        with urllib.request.urlopen(req, timeout=60) as r:
            raw = r.read().decode(); status = r.status
    except urllib.error.HTTPError as e:
        raw = e.read().decode(); status = e.code
    ms = int((time.time() - t) * 1000)
    msg = None
    for line in raw.splitlines():
        if line.startswith("data:"):
            msg = json.loads(line[5:].strip())
    if msg is None:
        try: msg = json.loads(raw)
        except Exception: msg = {"_raw": raw[:200]}
    return status, ms, msg

def summary(res):
    if "error" in res: return "RPC-ERROR " + json.dumps(res["error"])[:200]
    r = res.get("result", {})
    if r.get("isError"):
        txt = " ".join(c.get("text", "") for c in r.get("content", []))
        return "TOOL-ERROR " + txt[:300]
    txt = " ".join(c.get("text", "") for c in r.get("content", []) if c.get("type") == "text")
    try:
        d = json.loads(txt)
        if isinstance(d, dict):
            shape = {k: (len(v) if isinstance(v, (list, dict)) else type(v).__name__) for k, v in list(d.items())[:12]}
            return "OK keys=" + json.dumps(shape, ensure_ascii=False)
        if isinstance(d, list): return "OK list len=%d" % len(d)
    except Exception:
        pass
    return "OK text len=%d" % len(txt)

for role in ("viewer", "admin"):
    s, ms, m = rpc(role, "initialize", {"protocolVersion": "2025-06-18", "capabilities": {},
                                        "clientInfo": {"name": "probe", "version": "1"}})
    info = m.get("result", {}).get("serverInfo") if isinstance(m, dict) else None
    print(f"[{role}] initialize  http={s} {ms}ms server={info}")
    s, ms, m = rpc(role, "tools/list", rid=2)
    tools = [t["name"] for t in m.get("result", {}).get("tools", [])]
    print(f"[{role}] tools/list  http={s} {ms}ms count={len(tools)}")
    print(f"[{role}] tools: {','.join(sorted(tools))}")

calls = [
    ("viewer", "list_collections", {}),
    ("viewer", "get_dashboard_stats", {}),
    ("viewer", "list_conversations", {"channel": "official", "limit": 3}),
    ("viewer", "search_tasks", {"limit": 3}),
    ("viewer", "get_escalations", {"limit": 3}),
    ("viewer", "list_users", {}),
    ("viewer", "get_moderator_performance", {}),
    ("viewer", "get_payments", {"limit": 3}),
    ("viewer", "get_attendance", {"date": time.strftime("%Y-%m-%d")}),
    ("viewer", "get_activities", {"limit": 3}),
    ("admin",  "search_clients", {"limit": 3}),
    ("viewer", "read_collection", {"collection": "orders", "limit": 1}),
    ("viewer", "read_collection", {"collection": "payroll_statements", "limit": 1}),
    ("viewer", "read_collection", {"collection": "audit_log", "limit": 1}),
]
for i, (role, name, args) in enumerate(calls):
    s, ms, m = rpc(role, "tools/call", {"name": name, "arguments": args}, rid=10 + i)
    label = name + (":" + args["collection"] if "collection" in args else "")
    print(f"[{role}] {label:34s} http={s} {ms:6d}ms  {summary(m)}")
PY
# PowerShell appends a CRLF when piping to ssh; stop before bash reads it.
exit 0
