import argparse
import json
import os
import queue
import shutil
import subprocess
import sys
import tempfile
import threading
import time
from pathlib import Path

def serve_mcp(delay):
    for line in sys.stdin:
        request = json.loads(line)
        if "id" not in request:
            continue
        method = request.get("method")
        result = {}
        if method == "initialize":
            time.sleep(delay)
            result = {"protocolVersion": request["params"]["protocolVersion"],
                      "capabilities": {"tools": {}},
                      "serverInfo": {"name": "isolated-delay-fixture", "version": "1"}}
        elif method == "tools/list":
            result = {"tools": []}
        print(json.dumps({"jsonrpc": "2.0", "id": request["id"], "result": result}), flush=True)


def receive_lines(stream, inbox):
    for line in stream:
        inbox.put(line)
    inbox.put(None)


parser = argparse.ArgumentParser(description="Measure a native Codex checkpoint with a synthetic slow MCP server.")
parser.add_argument("--codex", default=shutil.which("codex"))
parser.add_argument("--serve-mcp", type=float)
options = parser.parse_args()
if options.serve_mcp is not None:
    serve_mcp(options.serve_mcp)
    raise SystemExit(0)
if not options.codex:
    parser.error("a Codex executable is required")
fixture = Path(__file__).resolve()
test_model = json.loads(subprocess.check_output(
    ["node", "--input-type=module", "-e",
     "console.log(JSON.stringify((await import(process.argv[1])).testModel))",
     (fixture.parents[2] / "src" / "install" / "test-model.ts").as_uri()],
    text=True, timeout=10))
for delay in (None, 2, 5):
    with tempfile.TemporaryDirectory(prefix="herdr-upstream-") as scratch:
        home = Path(scratch) / "profile"
        work = Path(scratch) / "workspace"
        home.mkdir()
        work.mkdir()
        args = [options.codex, "app-server", "--stdio"]
        config = (f"model = {json.dumps(test_model['modelId'])}\n"
                  f"model_reasoning_effort = {json.dumps(test_model['reasoningEffort'])}\n")
        if delay is not None:
            config += ("[mcp_servers.isolated_delay]\n"
                       f"command = {json.dumps(sys.executable)}\n"
                       f"args = {json.dumps([str(fixture), '--serve-mcp', str(delay)])}\n"
                       "startup_timeout_sec = 8\n")
        (home / "config.toml").write_text(config, encoding="utf-8")
        # The hosted probe uses a disposable profile and no provider credentials.
        keys = ("PATH", "SYSTEMROOT", "WINDIR", "COMSPEC", "TEMP", "TMP", "PATHEXT", "USERPROFILE")
        env = {key: os.environ[key] for key in keys if key in os.environ}
        env.update({"CODEX_HOME": str(home), "NO_COLOR": "1"})
        version = subprocess.check_output([options.codex, "--version"], cwd=work, env=env,
                                          text=True, timeout=10).strip()
        started = time.monotonic()
        inbox = queue.Queue()
        with open(Path(scratch) / "stderr.log", "w+") as stderr:
            child = subprocess.Popen(args, stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=stderr,
                                     text=True, cwd=work, env=env)
            reader = threading.Thread(target=receive_lines, args=(child.stdout, inbox), daemon=True)
            reader.start()
            observations = []
            def request(ident, method, params):
                began = time.monotonic()
                child.stdin.write(json.dumps({"id": ident, "method": method, "params": params}) + "\n")
                child.stdin.flush()
                while True:
                    remaining = began + 12 - time.monotonic()
                    if remaining <= 0:
                        raise TimeoutError(method)
                    line = inbox.get(timeout=remaining)
                    if line is None:
                        raise RuntimeError(f"App server exited during {method}")
                    msg = json.loads(line)
                    name = msg.get("method", "")
                    if name == "turn/started":
                        raise RuntimeError("Unexpected model-turn event")
                    if name == "mcpServer/startupStatus/updated":
                        value = msg.get("params", {})
                        observations.append((round(time.monotonic() - started, 3), value.get("status")))
                    if msg.get("id") == ident:
                        if "error" in msg:
                            raise RuntimeError((method, msg["error"].get("message")))
                        return msg["result"], round(time.monotonic() - began, 3)
            try:
                request(1, "initialize", {"clientInfo": {"name": "herdr_zero_turn_probe", "version": "1"},
                                           "capabilities": {"experimentalApi": True}})
                child.stdin.write('{"method":"initialized"}\n')
                child.stdin.flush()
                opened, opening_seconds = request(2, "thread/start", {"cwd": str(work), "model": test_model["modelId"],
                        "approvalPolicy": "never", "sandbox": "read-only"})
                thread = opened["thread"]["id"]
                if opened.get("model") != test_model["modelId"] or opened.get("reasoningEffort") != test_model["reasoningEffort"]:
                    raise RuntimeError("Codex did not acknowledge the test model and effort")
                if opened.get("sandbox", {}).get("type") != "readOnly" or opened.get("approvalPolicy") != "never":
                    raise RuntimeError("Codex did not acknowledge the read-only probe policy")
                _, persist_seconds = request(3, "thread/inject_items", {"threadId": thread, "items": [
                    {"type": "message", "role": "developer", "content": [
                        {"type": "input_text", "text": "Machine checkpoint for an isolated zero-turn test."}]}]})
                print(json.dumps({"codex": version, "mcp_delay_seconds": delay, "thread_start_seconds": opening_seconds,
                                  "checkpoint_seconds": persist_seconds, "mcp_status": observations}), flush=True)
            finally:
                child.stdin.close()
                try:
                    child.wait(timeout=5)
                except subprocess.TimeoutExpired:
                    child.terminate()
                    child.wait(timeout=5)
                reader.join(timeout=2)
                child.stdout.close()
