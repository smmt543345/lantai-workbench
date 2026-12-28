"""Minimal standard-library JSON-RPC sidecar SDK for Historia Workbench."""

import inspect
import json
import os
import sys
import threading
import traceback


class Context:
    def __init__(self, plugin, project_id=None):
        self._plugin = plugin
        self.project_id = project_id
        self.plugin_id = os.environ.get("HW_PLUGIN_ID", "")

    def call(self, method, params=None, timeout=30):
        return self._plugin._host_call(method, params, timeout, self.project_id)

    def log(self, msg):
        print(str(msg), file=sys.stderr, flush=True)


class Plugin:
    def __init__(self):
        self._commands = {}
        self._write_lock = threading.Lock()
        self._cond = threading.Condition()
        self._pending = {}
        self._next_id = 0
        self._stop_event = threading.Event()
        self.manifest = {}
        self.plugin_id = os.environ.get("HW_PLUGIN_ID", "")

    def command(self, name):
        def decorator(fn):
            key = str(name)
            if ":" in key:
                key = key.rsplit(":", 1)[1]
            self._commands[key] = fn
            return fn
        return decorator

    def _send(self, obj):
        line = json.dumps(obj, ensure_ascii=False)
        with self._write_lock:
            sys.stdout.write(line + "\n")
            sys.stdout.flush()

    def _host_call(self, method, params, timeout, project_id):
        inner_params = dict(params) if isinstance(params, dict) else {}
        if project_id and "projectId" not in inner_params:
            inner_params["projectId"] = project_id
        with self._cond:
            self._next_id += 1
            req_id = self._next_id
            key = str(req_id)
            box = {"done": False, "response": None}
            self._pending[key] = box
        try:
            self._send({
                "jsonrpc": "2.0",
                "id": req_id,
                "method": "host.call",
                "params": {"method": method, "params": inner_params},
            })
        except Exception:
            with self._cond:
                self._pending.pop(key, None)
            raise
        with self._cond:
            ok = self._cond.wait_for(lambda: box["done"], timeout=timeout)
            self._pending.pop(key, None)
        if not ok:
            raise TimeoutError("host.call 超时（{}秒）：{}".format(timeout, method))
        resp = box["response"] or {}
        if resp.get("error"):
            err = resp["error"]
            raise RuntimeError("host.call 被拒绝或失败（{}）：{}".format(err.get("code"), err.get("message")))
        return resp.get("result")

    def _handle_line(self, line):
        text = line.strip()
        if not text:
            return
        try:
            msg = json.loads(text)
        except Exception as exc:
            print("忽略非 JSON stdin 行：{}".format(exc), file=sys.stderr, flush=True)
            return
        if not isinstance(msg, dict):
            return
        if "method" in msg and msg.get("method"):
            method = msg["method"]
            msg_id = msg.get("id")
            params = msg.get("params") or {}
            if msg_id is None:
                return
            if method == "initialize":
                if isinstance(params, dict):
                    self.manifest = params.get("manifest") or {}
                    self.plugin_id = params.get("pluginId") or self.plugin_id
                self._send({
                    "jsonrpc": "2.0",
                    "id": msg_id,
                    "result": {"ok": True, "pluginId": self.plugin_id, "sdkVersion": "1.0.0"},
                })
            elif method == "shutdown":
                self._send({"jsonrpc": "2.0", "id": msg_id, "result": {"ok": True}})
                self._stop_event.set()
                sys.stdout.flush()
                sys.stderr.flush()
                os._exit(0)
            elif method == "execute":
                t = threading.Thread(target=self._handle_execute, args=(msg_id, params), daemon=True)
                t.start()
            else:
                self._send({
                    "jsonrpc": "2.0",
                    "id": msg_id,
                    "error": {"code": -32601, "message": "不支持的方法：{}".format(method)},
                })
        elif "id" in msg and ("result" in msg or "error" in msg):
            key = str(msg.get("id"))
            with self._cond:
                box = self._pending.get(key)
                if box is not None:
                    box["response"] = msg
                    box["done"] = True
                    self._cond.notify_all()

    def _invoke_handler(self, handler, ctx, params):
        try:
            sig = inspect.signature(handler)
            positional = [
                p for p in sig.parameters.values()
                if p.kind in (inspect.Parameter.POSITIONAL_ONLY, inspect.Parameter.POSITIONAL_OR_KEYWORD)
            ]
            has_varargs = any(p.kind == inspect.Parameter.VAR_POSITIONAL for p in sig.parameters.values())
        except (TypeError, ValueError):
            return handler(ctx, params)
        if has_varargs or len(positional) >= 2:
            return handler(ctx, params)
        if len(positional) == 1:
            return handler(ctx)
        return handler()

    def _handle_execute(self, msg_id, params):
        try:
            command = str(params.get("command") or "")
            key = command.rsplit(":", 1)[-1] if ":" in command else command
            handler = self._commands.get(command) or self._commands.get(key)
            if handler is None:
                raise ValueError("插件未注册命令：{}".format(command))
            ctx = Context(self, params.get("projectId"))
            result = self._invoke_handler(handler, ctx, params)
            if isinstance(result, str):
                result = {"summary": "命令执行完成", "markdown": result, "changeSet": []}
            elif not isinstance(result, dict):
                result = {"summary": "命令执行完成", "data": result}
            self._send({"jsonrpc": "2.0", "id": msg_id, "result": result})
        except Exception as exc:
            try:
                print(traceback.format_exc(), file=sys.stderr, flush=True)
            except Exception:
                pass
            self._send({
                "jsonrpc": "2.0",
                "id": msg_id,
                "error": {"code": -32000, "message": str(exc) or repr(exc)},
            })

    def _reader_loop(self):
        try:
            while True:
                line = sys.stdin.readline()
                if not line:
                    break
                self._handle_line(line)
        except Exception as exc:
            try:
                print("stdin 读取线程异常：{}".format(exc), file=sys.stderr, flush=True)
            except Exception:
                pass
        finally:
            self._stop_event.set()
            with self._cond:
                for box in self._pending.values():
                    box["done"] = True
                    box["response"] = {"error": {"code": -32000, "message": "宿主连接已关闭"}}
                self._cond.notify_all()

    def run(self):
        reader = threading.Thread(target=self._reader_loop, daemon=True)
        reader.start()
        try:
            while not self._stop_event.wait(timeout=1.0):
                pass
        except KeyboardInterrupt:
            pass
