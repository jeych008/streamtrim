#!/usr/bin/env python3
"""AMO 上传/建版本 —— 纯标准库实现，避免额外依赖。"""
import base64, hashlib, hmac, json, os, sys, time, urllib.request, urllib.error, uuid as _uuid

CRED = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), ".amo-creds.json")
API = "https://addons.mozilla.org/api/v5"
SLUG = "streamtrim"


def b64(b: bytes) -> str:
    return base64.urlsafe_b64encode(b).rstrip(b"=").decode()


def jwt_token(issuer: str, secret: str) -> str:
    now = int(time.time())
    header = {"alg": "HS256", "typ": "JWT"}
    payload = {"iss": issuer, "jti": str(_uuid.uuid4()), "iat": now, "exp": now + 300}
    signing_input = (
        b64(json.dumps(header, separators=(",", ":")).encode())
        + "."
        + b64(json.dumps(payload, separators=(",", ":")).encode())
    )
    sig = hmac.new(secret.encode(), signing_input.encode(), hashlib.sha256).digest()
    return signing_input + "." + b64(sig)


def post(url: str, token: str, body: bytes, ctype: str):
    req = urllib.request.Request(url, data=body, method="POST")
    req.add_header("Authorization", "JWT " + token)
    req.add_header("Content-Type", ctype)
    try:
        with urllib.request.urlopen(req, timeout=600) as r:
            return r.status, json.loads(r.read().decode())
    except urllib.error.HTTPError as e:
        raw = e.read().decode(errors="replace")
        try:
            return e.code, json.loads(raw)
        except Exception:
            return e.code, {"raw": raw}


def upload(xpi: str, token: str):
    boundary = "----amo" + _uuid.uuid4().hex
    fname = os.path.basename(xpi)
    with open(xpi, "rb") as f:
        data = f.read()
    parts = []
    parts.append(("--" + boundary + "\r\n").encode())
    parts.append(b'Content-Disposition: form-data; name="channel"\r\n\r\n')
    parts.append(b"listed")
    parts.append(("\r\n--" + boundary + "\r\n").encode())
    parts.append(
        ('Content-Disposition: form-data; name="upload"; filename="%s"\r\n' % fname).encode()
    )
    parts.append(b"Content-Type: application/x-xpinstall\r\n\r\n")
    parts.append(data)
    parts.append(("\r\n--" + boundary + "--\r\n").encode())
    body = b"".join(parts)
    return post(API + "/addons/upload/", token, body,
                "multipart/form-data; boundary=" + boundary)


def create_version(upload_uuid: str, token: str, notes: dict):
    payload = {"upload": upload_uuid, "channel": "listed", "release_notes": notes}
    body = json.dumps(payload).encode()
    return post(API + "/addons/addon/%s/versions/" % SLUG, token, body, "application/json")


if __name__ == "__main__":
    mode = sys.argv[1]
    c = json.load(open(CRED))
    tok = jwt_token(c["issuer"], c["secret"])
    if mode == "upload":
        xpi = sys.argv[2]
        code, out = upload(xpi, tok)
        print("HTTP", code)
        keep = {k: out.get(k) for k in ("uuid", "valid", "processed", "errors",
                                        "warnings", "message", "validation_url", "raw")}
        print(json.dumps(keep, ensure_ascii=False, indent=2))
        if out.get("uuid"):
            json.dump(out, open("/tmp/amo_upload_result.json", "w"))
        errs = []
        if isinstance(out.get("validation"), dict):
            errs = out["validation"].get("errors", [])
        print("detail_errors:", json.dumps(errs, ensure_ascii=False))
    elif mode == "create":
        up = json.load(open("/tmp/amo_upload_result.json"))
        notes = {
            "en-US": "Fixes localization being silently unavailable inside content scripts on Firefox: "
                     "the module global was resolved from `self` (the page window) instead of `globalThis` "
                     "(the content-script sandbox that holds extension APIs), so the in-page button fell back "
                     "to a placeholder. Extension internals are also no longer exposed on the page window. "
                     "No permission or data-handling changes.",
            "zh-CN": "修复 Firefox 内容脚本内本地化整体失效：模块全局对象原取自 `self`（页面 window），"
                     "而扩展 API 只挂在 `globalThis`（脚本沙箱）上，导致页内按钮回退为占位符。"
                     "同时不再把扩展内部对象挂到网页 window 上。权限与数据处理无任何变化。",
        }
        code, out = create_version(up["uuid"], tok, notes)
        print("HTTP", code)
        print(json.dumps({k: out.get(k) for k in ("version", "status", "file", "message")},
                         ensure_ascii=False, indent=2)[:1500])
        if code >= 400:
            print(json.dumps(out, ensure_ascii=False)[:1500])
