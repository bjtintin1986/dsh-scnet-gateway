#!/usr/bin/env python3
"""Open a WebView login window for SCNet and write a JSON result.

Called by dsh-scnet-gateway as:
    python scnet_login_helper.py <result.json>
"""
from __future__ import annotations

import json
import os
import sys
import time
import urllib.error
import urllib.request
from pathlib import Path

CONSOLE_ORIGIN = "https://www.scnet.cn"
USER_AGENT = (
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
    "(KHTML, like Gecko) Chrome/153.0.0.0 Safari/537.36"
)


def write_result(path, data):
    p = Path(path)
    p.parent.mkdir(parents=True, exist_ok=True)
    tmp = p.with_suffix(p.suffix + ".tmp")
    tmp.write_text(json.dumps(data, ensure_ascii=False), encoding="utf-8")
    os.replace(tmp, p)


def console_request(session, method, path, body=None, timeout=20):
    headers = {
        "user-agent": USER_AGENT,
        "accept": "application/json, text/plain, */*",
        "referer": CONSOLE_ORIGIN + "/ui/console/index.html",
        "version": "2.9.2",
    }
    if session.get("cookie"):
        headers["cookie"] = session["cookie"]
    if session.get("token"):
        headers["token"] = session["token"]
    data = None
    if method == "POST":
        headers["content-type"] = "application/json"
        data = json.dumps(body or {}).encode("utf-8")
    req = urllib.request.Request(CONSOLE_ORIGIN + path, data=data, headers=headers, method=method)
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            payload = json.loads(resp.read().decode("utf-8", "replace"))
    except urllib.error.HTTPError as exc:
        raise RuntimeError("平台接口 HTTP %s" % exc.code)
    if isinstance(payload, dict) and payload.get("code") not in (None, "0", 0):
        raise RuntimeError(str(payload.get("msg") or "平台返回 code=%s" % payload.get("code")))
    return payload.get("data") if isinstance(payload, dict) else payload


def list_of(data):
    if isinstance(data, list):
        return data
    if isinstance(data, dict):
        for key in ("records", "list", "data", "rows", "items"):
            if isinstance(data.get(key), list):
                return data[key]
    return []


def cookies_to_string(cookies):
    pairs = {}

    def add(item):
        if item is None:
            return
        if isinstance(item, dict) or hasattr(item, "items"):
            for name, value in item.items():
                if value is not None:
                    pairs[str(name)] = str(getattr(value, "value", value))
            return
        if isinstance(item, str):
            for part in item.split(";"):
                if "=" in part:
                    name, value = part.split("=", 1)
                    pairs[name.strip()] = value.strip()

    if isinstance(cookies, (list, tuple)):
        for cookie in cookies:
            add(cookie)
    else:
        add(cookies)
    return "; ".join("%s=%s" % (name, value) for name, value in pairs.items())


def create_api_key(session, name=None):
    info = console_request(session, "GET", "/acx/user/accounts/account-user-info")
    rows = list_of(info)
    user = rows[0] if rows else {}
    payload = {
        "createUser": user.get("userId"),
        "apiKeyName": name or ("SCNet2API Hub " + time.strftime("%m-%d %H:%M")),
        "serviceTypes": ["model"],
        "accessibleModelScope": "ALL",
        "accountId": user.get("acctId") or user.get("accountId"),
        "groupId": user.get("groupId"),
    }
    result = console_request(session, "POST", "/acx/llm/api-key/create", payload)
    api_key = ""
    key_id = ""
    if isinstance(result, dict):
        api_key = str(result.get("apiKey") or result.get("key") or "")
        key_id = str(result.get("id") or "")
    if not api_key:
        raise RuntimeError("平台未返回 API Key")
    return {
        "apiKey": api_key,
        "apiKeyId": key_id,
        "userName": str(user.get("userName") or "SCNet"),
        "displayName": str(user.get("fullName") or user.get("userName") or "SCNet"),
    }


def run(result_path):
    outcome = {"ok": False, "error": "登录窗口已关闭，未完成登录"}
    try:
        import webview
    except Exception as exc:
        write_result(result_path, {"ok": False, "error": "登录组件不可用，请安装 pywebview：%s" % exc})
        return
    try:
        window = webview.create_window(
            "SCNet 账号登录",
            CONSOLE_ORIGIN + "/ui/console/index.html#/llm/free-credit",
            width=560,
            height=780,
            resizable=True,
            on_top=True,
        )
    except Exception as exc:
        write_result(result_path, {"ok": False, "error": "无法打开登录窗口：%s" % exc})
        return
    finished = [False]

    def poll():
        try:
            window.show()
            window.restore()
        except Exception:
            pass
        deadline = time.time() + 600
        while time.time() < deadline and not finished[0]:
            try:
                cookie = cookies_to_string(window.get_cookies())
                if "token=" in cookie.lower():
                    session = {"cookie": cookie, "token": ""}
                    if list_of(console_request(session, "GET", "/acx/user/accounts/account-user-info")):
                        created = create_api_key(session)
                        outcome.update(
                            {
                                "ok": True,
                                "cookie": cookie,
                                "token": "",
                                "apiKey": created["apiKey"],
                                "apiKeyId": created["apiKeyId"],
                                "name": created["userName"],
                                "displayName": created["displayName"],
                            }
                        )
                        finished[0] = True
                        try:
                            window.destroy()
                        except Exception:
                            pass
                        return
            except Exception:
                pass
            time.sleep(1.0)
        if not finished[0]:
            outcome["error"] = "登录超时或窗口已关闭"
            try:
                window.destroy()
            except Exception:
                pass

    try:
        webview.start(poll, private_mode=False)
    except Exception as exc:
        outcome["error"] = "登录窗口异常：%s" % exc
    if not finished[0]:
        try:
            cookie = cookies_to_string(window.get_cookies())
            if "token=" in cookie.lower():
                session = {"cookie": cookie, "token": ""}
                if list_of(console_request(session, "GET", "/acx/user/accounts/account-user-info")):
                    created = create_api_key(session)
                    outcome.update(
                        {
                            "ok": True,
                            "cookie": cookie,
                            "token": "",
                            "apiKey": created["apiKey"],
                            "apiKeyId": created["apiKeyId"],
                            "name": created["userName"],
                            "displayName": created["displayName"],
                        }
                    )
        except Exception:
            pass
    write_result(result_path, outcome)


if __name__ == "__main__":
    if len(sys.argv) < 2:
        raise SystemExit("usage: scnet_login_helper.py <result.json>")
    run(sys.argv[1])
