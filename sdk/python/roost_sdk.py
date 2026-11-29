#!/usr/bin/env python3
"""
栖 Roost 外部插件 SDK（Python，单文件，协议 v2）
==============================================

不装包，把这个文件拷到插件目录就能用。

    from roost_sdk import Plugin

    p = Plugin(id='my-plugin', capabilities=['storage'])

    @p.command('hello [名字]', desc='打个招呼')
    def hello(m):
        m.reply(f'你好，{m.args[0] if m.args else m.name}')

    if __name__ == '__main__':
        p.run()

协议 v1 的 API 全部保留；v2 的 ctx 能力在 p.ctx / m.ctx 上，
按 plugin.json 的 capabilities 放行，默认只有 core。
stdout 只能写协议消息，调试输出请用 stderr。
"""
from __future__ import annotations

import json
import queue
import sys
import threading
import traceback
import uuid
from dataclasses import dataclass, field
from typing import Any, Callable, Dict, List, Optional


def _send(obj: Dict[str, Any]) -> None:
    sys.stdout.write(json.dumps(obj, ensure_ascii=False) + "\n")
    sys.stdout.flush()


class _Namespace:
    """把 method 前缀拼成 call(method, args) 的懒代理"""

    def __init__(self, call: Callable, prefix: str) -> None:
        self._call = call
        self._prefix = prefix

    def __getattr__(self, name: str) -> Callable:
        if name.startswith("_"):
            raise AttributeError(name)

        def invoke(*args: Any) -> Any:
            return self._call(self._prefix + name, list(args))

        return invoke


class Context:
    """外部插件可用的 ctx 能力（Promise 语义，Python 里表现为阻塞返回）"""

    def __init__(self, plugin: "Plugin", seq: int = 0) -> None:
        self.plugin = plugin
        self.seq = seq

    def call(self, method: str, args: Optional[List[Any]] = None) -> Any:
        return self.plugin.call(method, args or [], self.seq)

    @property
    def storage(self) -> "StorageApi":
        return StorageApi(self)

    @property
    def state(self) -> "StateApi":
        return StateApi(self)

    @property
    def config(self) -> "ConfigApi":
        return ConfigApi(self)

    def api(self, name: str, *args: Any) -> Any:
        return self.call("api", [name, *args])

    def md(self, name: str, *args: Any) -> Any:
        return self.call("md", [name, *args])

    @property
    def permission(self) -> "PermissionApi":
        return PermissionApi(self)

    @property
    def identity(self) -> _Namespace:
        return _Namespace(self.call, "identity.")

    @property
    def ledger(self) -> _Namespace:
        return _Namespace(self.call, "ledger.")

    @property
    def reach(self) -> _Namespace:
        return _Namespace(self.call, "reach.")

    @property
    def gate(self) -> _Namespace:
        return _Namespace(self.call, "gate.")

    @property
    def delivery(self) -> _Namespace:
        return _Namespace(self.call, "delivery.")

    @property
    def dev(self) -> _Namespace:
        return _Namespace(self.call, "dev.")

    @property
    def mail(self) -> _Namespace:
        return _Namespace(self.call, "mail.")

    @property
    def ext(self) -> _Namespace:
        return _Namespace(self.call, "ext.")

    def push(self, chat_id: str, text: str, opts: Optional[Dict[str, Any]] = None) -> Any:
        return self.call("push.send", [chat_id, text, opts or {}])

    def send(self, chat_id: str, text: str, opts: Optional[Dict[str, Any]] = None) -> None:
        opts = opts or {}
        _send({
            "t": "send", "seq": self.seq, "chatId": str(chat_id),
            "kind": opts.get("kind", "group"), "text": str(text),
            **({"requestId": str(opts["requestId"])} if opts.get("requestId") else {}),
        })

    def quota_left(self, chat_id: str, kind: str = "group") -> Any:
        return self.call("quota.left", [chat_id, kind])

    def is_sticky(self, chat_id: str) -> Any:
        return self.call("push.isSticky", [chat_id])

    def prompt(self, text: str, opts: Optional[Dict[str, Any]] = None) -> Any:
        return self.call("prompt.ask", [text, opts or {}])

    def wait(self, opts: Optional[Dict[str, Any]] = None) -> Any:
        return self.call("prompt.wait", [opts or {}])

    def cancel_wait(self) -> Any:
        return self.call("prompt.cancel")

    def set_dashboard(self, data: Dict[str, Any]) -> Any:
        return self.call("dashboard.set", [data])

    def register_page(self, page: Dict[str, Any]) -> Any:
        return self.call("page.register", [page])

    def register_route(self, method: str, pattern: str, fn: Callable) -> Any:
        return self.plugin.register_route(method, pattern, fn)

    def register_tool(self, spec: Dict[str, Any]) -> Any:
        return self.plugin.register_tool(spec)

    def tools(self, opts: Optional[Dict[str, Any]] = None) -> Any:
        return self.call("tools.list", [opts or {}])

    def call_tool(self, name: str, args: Optional[Dict[str, Any]] = None, opts: Optional[Dict[str, Any]] = None) -> Any:
        return self.call("tools.call", [name, args or {}, opts or {}])

    def on(self, event: str, fn: Callable) -> Any:
        return self.plugin.on(event, fn)

    def schedule(self, name: str, every_ms: int, fn: Callable) -> Any:
        return self.plugin.schedule(name, every_ms, fn)

    def use(self, name: str, fn: Callable) -> Any:
        return self.plugin.use(name, fn)


class StorageApi:
    def __init__(self, ctx: Context) -> None:
        self.ctx = ctx

    def get(self, key: str, fallback: Any = None) -> Any:
        return self.ctx.call("storage.get", [key, fallback])

    def set(self, key: str, value: Any) -> Any:
        return self.ctx.call("storage.set", [key, value])

    def delete(self, key: str) -> Any:
        return self.ctx.call("storage.delete", [key])

    def keys(self) -> Any:
        return self.ctx.call("storage.keys")

    def flush(self) -> Any:
        return self.ctx.call("storage.flush")

    def update(self, key: str, fn: Callable, fallback: Any = None) -> Any:
        cur = self.get(key, fallback)
        nxt = fn(cur)
        if nxt is not None:
            self.set(key, nxt)
            return nxt
        return cur


class StateApi:
    def __init__(self, ctx: Context) -> None:
        self.ctx = ctx

    def get(self, key: str) -> Any:
        return self.ctx.call("state.get", [key])

    def set(self, key: str, value: Any) -> Any:
        return self.ctx.call("state.set", [key, value])

    def delete(self, key: str) -> Any:
        return self.ctx.call("state.delete", [key])


class ConfigApi:
    def __init__(self, ctx: Context) -> None:
        self.ctx = ctx

    def get(self) -> Any:
        return self.ctx.call("config.get")

    def set(self, patch: Dict[str, Any]) -> Any:
        return self.ctx.call("config.set", [patch])


class PermissionApi:
    def __init__(self, ctx: Context) -> None:
        self.ctx = ctx

    def level_of(self) -> Any:
        return self.ctx.call("permission.levelOf")

    def can(self, need: str = "admin") -> Any:
        return self.ctx.call("permission.can", [need])

    def is_owner(self, user_id: str) -> Any:
        return self.ctx.call("permission.isOwner", [user_id])

    def is_group_admin(self, group_openid: str, user_id: str) -> Any:
        return self.ctx.call("permission.isGroupAdmin", [group_openid, user_id])

    def scope_of(self) -> Any:
        return self.ctx.call("permission.scopeOf")

    def level(self, offset: int = 0) -> Any:
        return self.ctx.call("permission.level", [offset])

    def define_levels(self, mapping: Dict[str, int]) -> Any:
        return self.ctx.call("permission.defineLevels", [mapping])


@dataclass
class Msg:
    """收到的一条消息"""

    seq: int
    plugin: Optional["Plugin"] = None
    target: str = ""
    id: str = ""
    kind: str = ""
    group: str = ""
    guild_id: str = ""
    channel_id: str = ""
    user: str = ""
    name: str = ""
    content: str = ""
    command: str = ""
    args: List[str] = field(default_factory=list)
    is_command: bool = False
    mentioned: bool = False
    level: int = 9999
    scope: str = ""
    uin: str = ""
    group_uin: str = ""
    at: int = 0
    raw: Dict[str, Any] = field(default_factory=dict)
    ctx: Optional[Context] = None
    _next_done: bool = False

    def _frame(self, **extra: Any) -> Dict[str, Any]:
        return {
            "t": "reply", "seq": self.seq,
            **({"target": self.target} if self.target else {}),
            **extra,
        }

    def reply(self, text: str) -> None:
        _send(self._frame(text=str(text)))

    def reply_image(self, url: str) -> None:
        _send(self._frame(image=str(url)))

    def reply_image_path(self, rel_path: str) -> None:
        _send(self._frame(imagePath=str(rel_path)))

    def reply_image_base64(self, base64_text: str) -> None:
        _send(self._frame(imageBase64=str(base64_text)))

    def push(self, text: str) -> None:
        if self.target:
            chat = self.raw.get("group") or self.raw.get("user") or ""
            kind = "group" if self.raw.get("group") else "c2c"
            _send({"t": "send", "seq": self.seq, "chatId": chat, "kind": kind, "text": str(text)})
        else:
            _send({"t": "push", "seq": self.seq, "text": str(text)})

    def next(self) -> Any:
        if not self.target:
            return None
        self._next_done = True
        return self.plugin.call("middleware.next", [self.target])

    def log(self, level: str, text: str) -> None:
        _send({"t": "log", "level": level, "msg": str(text)})


class Plugin:
    def __init__(
        self,
        id: str,
        name: Optional[str] = None,
        version: str = "0.0.0",
        config: Optional[Dict[str, Any]] = None,
        levels: Optional[List[str]] = None,
        capabilities: Optional[List[str]] = None,
    ) -> None:
        self.id = id
        self.name = name or id
        self.version = version
        self.config = config or {}
        self.levels = levels or []
        self.capabilities = capabilities or []
        self._commands: Dict[str, Dict[str, Any]] = {}
        self._menus: List[Dict[str, Any]] = []
        self._listeners: List[Callable[[Msg], Any]] = []
        self._events: Dict[str, List[Callable]] = {}
        self._callbacks: Dict[str, Dict[str, Any]] = {}
        self._cb_seq = 0
        self._calls: Dict[str, threading.Event] = {}
        self._results: Dict[str, Dict[str, Any]] = {}
        self._queue: queue.Queue = queue.Queue()
        self._pre_calls: List[List[Any]] = []
        self._started = False
        self._ctx = Context(self)

    @property
    def ctx(self) -> Context:
        return self._ctx

    def command(self, pattern: str, desc: str = "", alias: Optional[List[str]] = None):
        def deco(fn):
            name = pattern.strip().split()[0]
            entry = {"pattern": pattern, "desc": desc, "fn": fn}
            self._commands[name] = entry
            for a in alias or []:
                self._commands[a] = entry
            return fn
        return deco

    def on_message(self, fn: Callable[[Msg], Any]):
        self._listeners.append(fn)
        return fn

    def on(self, event: str, fn: Callable) -> Callable:
        self._events.setdefault(event, []).append(fn)
        # 订阅统一在 ready 之后发，避免声明期的 call 跑到 ready 前面
        return fn

    def menu(self, title: str, items: List[Dict[str, str]]) -> None:
        self._menus.append({"title": title, "items": items})

    # ---------------- v2 ----------------

    def call(self, method: str, args: Optional[List[Any]] = None, seq: int = 0) -> Any:
        args = args or []
        if not self._started:
            # 声明期还没有 reader 线程，排队到 ready 之后发；注册类调用不需要返回值
            self._pre_calls.append([method, args, seq])
            return None
        call_id = f"c:{uuid.uuid4().hex}"
        done = threading.Event()
        self._calls[call_id] = done
        _send({"t": "call", "id": call_id, "method": method, "args": args or [], "seq": seq})
        if not done.wait(20):
            self._calls.pop(call_id, None)
            raise TimeoutError(f"调用 {method} 超时")
        result = self._results.pop(call_id, {})
        if not result.get("ok", False):
            err = RuntimeError(str(result.get("error", "调用失败")))
            setattr(err, "code", result.get("code", ""))
            raise err
        return result.get("value")

    def send(self, chat_id: str, text: str, opts: Optional[Dict[str, Any]] = None) -> None:
        opts = opts or {}
        _send({
            "t": "send", "seq": 0, "chatId": str(chat_id),
            "kind": opts.get("kind", "group"), "text": str(text),
            **({"requestId": str(opts["requestId"])} if opts.get("requestId") else {}),
        })

    def _cb(self, kind: str, fn: Callable) -> str:
        self._cb_seq += 1
        ref = f"cb:{self._cb_seq}"
        self._callbacks[ref] = {"kind": kind, "fn": fn}
        return ref

    def schedule(self, name: str, every_ms: int, fn: Callable) -> Any:
        return self.call("schedule.add", [name, int(every_ms) or 60_000, self._cb("schedule", fn)])

    def use(self, name: str, fn: Callable) -> Any:
        return self.call("middleware.use", [name, self._cb("middleware", fn)])

    def register_tool(self, spec: Dict[str, Any]) -> Any:
        ref = self._cb("tool", spec.get("execute"))
        return self.call("tools.register", [{**{k: v for k, v in spec.items() if k != "execute"}, "execute": ref}])

    def register_route(self, method: str, pattern: str, fn: Callable) -> Any:
        return self.call("route.register", [method, pattern, self._cb("route", fn)])

    # ---------------- 主循环 ----------------

    def run(self) -> None:
        reader = threading.Thread(target=self._reader, daemon=True)
        reader.start()
        while True:
            obj = self._queue.get()
            if obj is None:
                break
            t = obj.get("t")
            try:
                if t == "msg":
                    self._handle(obj)
                elif t == "event":
                    self._event(obj)
                elif t == "invoke":
                    self._invoke(obj)
            except Exception:
                self._log("error", traceback.format_exc(limit=3))

    def _reader(self) -> None:
        for line in sys.stdin:
            line = line.strip()
            if not line:
                continue
            try:
                obj = json.loads(line)
            except Exception:
                self._log("warn", f"收到无法解析的行：{line[:120]}")
                continue
            t = obj.get("t")
            if t == "callRes":
                cid = str(obj.get("id", ""))
                self._results[cid] = obj
                done = self._calls.pop(cid, None)
                if done:
                    done.set()
            elif t == "init":
                if isinstance(obj.get("config"), dict):
                    self.config.update(obj["config"])
                self._ready()
            elif t == "shutdown":
                self._queue.put(None)
                break
            else:
                self._queue.put(obj)

    def _ready(self) -> None:
        _send({
            "t": "ready", "id": self.id, "name": self.name, "version": self.version,
            "protocol": 2, "capabilities": self.capabilities,
            "commands": [
                {"name": k, "desc": v["desc"], "pattern": v["pattern"], **({"admin": v["admin"]} if v.get("admin") else {})}
                for k, v in self._commands.items()
            ],
            "menus": self._menus, "levels": self.levels,
        })
        # 这里运行在 reader 线程，不能同步等 callRes（会把自己堵死）
        self._started = True
        pending = [(m, a, s) for m, a, s in self._pre_calls]
        pending += [("event.subscribe", [e], 0) for e in self._events]
        self._pre_calls.clear()
        for method, args, seq in pending:
            _send({
                "t": "call", "id": f"c:{uuid.uuid4().hex}",
                "method": method, "args": args, "seq": seq,
            })

    def _msg(self, seq: int, raw: Dict[str, Any], target: str = "") -> Msg:
        return Msg(
            seq=seq, plugin=self, target=target, id=raw.get("id", ""),
            kind=raw.get("kind", ""), group=raw.get("group", ""),
            guild_id=raw.get("guildId", ""), channel_id=raw.get("channelId", ""),
            user=raw.get("user", ""), name=raw.get("name", ""),
            content=raw.get("content", ""), command=raw.get("command", ""),
            args=raw.get("args") or [], is_command=bool(raw.get("isCommand")),
            mentioned=bool(raw.get("mentioned")), level=raw.get("level", 9999),
            scope=raw.get("scope", ""), uin=raw.get("uin", ""),
            group_uin=raw.get("groupUin", ""), at=raw.get("at", 0), raw=raw,
            ctx=Context(self, seq),
        )

    def _event(self, obj: Dict[str, Any]) -> None:
        for fn in self._events.get(str(obj.get("name", "")), []):
            fn(self._msg(int(obj.get("seq") or 0), obj.get("msg") or {}))

    def _invoke(self, obj: Dict[str, Any]) -> None:
        cb = self._callbacks.get(str(obj.get("ref", "")))
        invoke_id = str(obj.get("id", ""))
        if not cb:
            _send({"t": "invokeRes", "id": invoke_id, "ok": False, "error": f"未登记的回调：{obj.get('ref')}"})
            return
        try:
            kind = cb.get("kind")
            if kind == "tool":
                value = cb["fn"](obj.get("args", {}), obj.get("call", {}))
            elif kind == "route":
                value = cb["fn"]({
                    "method": obj.get("method"), "pattern": obj.get("pattern"),
                    "query": obj.get("query") or {}, "params": obj.get("params") or {},
                    "body": obj.get("body"), "headers": obj.get("headers") or {},
                })
            elif kind == "middleware":
                value = cb["fn"](self._msg(int(obj.get("seq") or 0), obj.get("msg") or {}, invoke_id))
            else:
                value = cb["fn"](obj)
            if hasattr(value, "__await__"):
                # 同步 SDK 不接受 async 回调；明确报错比静默丢值好
                raise TypeError("Python SDK 的回调需为同步函数")
            _send({"t": "invokeRes", "id": invoke_id, "ok": True, "value": value if value is not None else None})
        except Exception as e:
            _send({"t": "invokeRes", "id": invoke_id, "ok": False, "error": traceback.format_exc(limit=3)})

    def _handle(self, obj: Dict[str, Any]) -> None:
        seq = int(obj.get("seq") or 0)
        raw = obj.get("msg") or {}
        m = self._msg(seq, raw)
        try:
            handled = False
            hit = self._commands.get(m.command) if m.is_command else None
            if hit:
                hit["fn"](m)
                handled = True
            else:
                for fn in self._listeners:
                    if fn(m) is True:
                        handled = True
                        break
            if handled:
                _send({"t": "handled", "seq": seq})
        except Exception:
            self._log("error", traceback.format_exc(limit=3))
            _send({"t": "error", "seq": seq, "msg": "插件处理消息时出错，详见日志"})

    def _log(self, level: str, text: str) -> None:
        _send({"t": "log", "level": level, "msg": str(text)})
