#!/usr/bin/env python3
"""钱塘化韵工作台 CLI：优先 Agent 密钥，管理员口令仅作人工兼容通道。"""
import argparse
import hashlib
import http.cookiejar
import json
import os
import pathlib
import stat
import sys
import urllib.error
import urllib.parse
import urllib.request
import uuid

BASE = os.environ.get("QTH_BASE", "http://127.0.0.1:8260").rstrip("/")
DEFAULT_PW_FILE = "/Users/texas/Documents/Codex的窝/钱塘化韵/官网/.data/管理员口令.txt"
PW_FILE = os.environ.get("QTH_PASSWORD_FILE", DEFAULT_PW_FILE)
KEY_FILE = os.environ.get("QTH_AGENT_KEY_FILE", "")


class Client:
    def __init__(self, base=BASE, pw_file=PW_FILE, key_file=KEY_FILE):
        self.base = base
        self.pw_file = pw_file
        self.key_file = key_file
        self.token = self._read_token(key_file) if key_file else None
        self.opener = urllib.request.build_opener(urllib.request.HTTPCookieProcessor(http.cookiejar.CookieJar()))

    @staticmethod
    def _read_token(path):
        file = pathlib.Path(path)
        if not file.exists():
            sys.exit(f"Agent 密钥文件不存在：{path}")
        mode = stat.S_IMODE(file.stat().st_mode)
        if mode & 0o077:
            sys.exit(f"Agent 密钥文件权限必须是 600：{path}")
        token = file.read_text(encoding="utf-8").strip()
        if not token:
            sys.exit("Agent 密钥文件为空")
        return token

    def request(self, method, path, data=None, raw=False, timeout=180, content_type=None):
        headers = {"Origin": self.base, "x-studio": "1"}
        if content_type:
            headers["Content-Type"] = content_type
        if self.token:
            headers["Authorization"] = "Bearer " + self.token
        body = None
        if data is not None:
            if raw:
                body = data
            else:
                body = json.dumps(data, ensure_ascii=False).encode()
                headers["Content-Type"] = "application/json"
        req = urllib.request.Request(self.base + path, method=method, data=body, headers=headers)
        try:
            with self.opener.open(req, timeout=timeout) as response:
                return response.status, response.read().decode()
        except urllib.error.HTTPError as error:
            return error.code, error.read().decode()
        except urllib.error.URLError as error:
            sys.exit(f"连不上工作台 {self.base}：{error.reason}")

    def login(self):
        if self.token:
            return
        password = pathlib.Path(self.pw_file).read_text(encoding="utf-8").strip()
        status, body = self.request("POST", "/api/login", {"password": password})
        if status != 200:
            sys.exit(f"登录失败 {status}: {body[:300]}")

    def upload_lanzou(self, draft_id, operation_id, paths, mode, code, term, name):
        items, files, total = [], [], 0
        for raw_path in paths:
            file = pathlib.Path(raw_path)
            if not file.is_file() or any(char in file.name for char in ['"', '\r', '\n']):
                sys.exit(f"文件或文件名无效：{raw_path}")
            content = file.read_bytes()
            total += len(content)
            if len(content) > 80 * 1024 * 1024 or total > 100 * 1024 * 1024:
                sys.exit("文件总量超过上传限制")
            items.append({"name": file.name, "size": len(content), "sha256": hashlib.sha256(content).hexdigest()})
            files.append((file.name, content))
        payload = {"operationId": operation_id, "draftId": draft_id, "mode": mode,
                   "code": code, "term": term, "items": items}
        if name:
            payload["name"] = name
        boundary = "----qth" + uuid.uuid4().hex
        chunks = []
        def text(value):
            chunks.append(value.encode("utf-8"))
        text(f"--{boundary}\r\nContent-Disposition: form-data; name=\"payload\"\r\n\r\n")
        text(json.dumps(payload, ensure_ascii=False) + "\r\n")
        for filename, content in files:
            text(f"--{boundary}\r\nContent-Disposition: form-data; name=\"file\"; filename=\"{filename}\"\r\n")
            text("Content-Type: application/octet-stream\r\n\r\n")
            chunks.append(content)
            text("\r\n")
        text(f"--{boundary}--\r\n")
        return self.request("POST", "/api/lanzou/batch", b"".join(chunks), raw=True,
                            timeout=170, content_type="multipart/form-data; boundary=" + boundary)

    @staticmethod
    def json_body(status, body, label):
        try:
            out = json.loads(body)
        except Exception:
            sys.exit(f"{label}返回非 JSON（{status}）：{body[:300]}")
        if status < 200 or status >= 300:
            sys.exit(f"{label}失败 {status}: {out.get('error', body[:300])}")
        return out

    def call(self, tool, args=None, draft_id="", worker_id="", timeout_ms=180000, request_id=""):
        request_id = request_id or "cli_" + uuid.uuid4().hex
        payload = {"tool": tool, "args": args or {}, "timeoutMs": timeout_ms, "requestId": request_id}
        if draft_id:
            payload["draftId"] = draft_id
        if worker_id:
            payload["workerId"] = worker_id
        status, body = self.request("POST", "/api/bridge/call", payload, timeout=timeout_ms / 1000 + 10)
        out = self.json_body(status, body, "桥")
        if not out.get("ok"):
            sys.exit(f"工具 {tool} 失败：{out.get('error')}")
        result = dict(out["result"])
        result["requestId"] = out.get("requestId") or request_id
        if out.get("state"):
            result["state"] = out["state"]
        return result


def main():
    parser = argparse.ArgumentParser(description="钱塘化韵公众号工作台客户端")
    parser.add_argument("cmd", choices=["status", "state", "call", "receipt", "export", "doc", "skills",
                                        "mp-create", "mp-state", "mp-progress", "mp-receipt", "mp-verify",
                                        "lanzou", "lanzou-job", "lanzou-fallback", "lanzou-browser-result", "lanzou-save"])
    parser.add_argument("rest", nargs="*", help="call: TOOL [json]; export: [out.html]; doc: [draftId]")
    parser.add_argument("--request-id", default="")
    parser.add_argument("--draft-id", default="")
    parser.add_argument("--worker-id", default="")
    parser.add_argument("--ownership", choices=["user", "agent-test"], default="user")
    parser.add_argument("--idempotency-key", default="")
    parser.add_argument("--attribution-required", action="store_true")
    parser.add_argument("--mode", choices=["combine", "separate"], default="combine")
    parser.add_argument("--code", default="auto")
    parser.add_argument("--term", type=int, default=0)
    parser.add_argument("--name", default="")
    parser.add_argument("--reason", default="")
    ns = parser.parse_args()
    client = Client()
    client.login()

    if ns.cmd == "status":
        print(client.request("GET", "/api/bridge/status")[1])
    elif ns.cmd == "state":
        print(client.request("GET", "/api/state")[1])
    elif ns.cmd == "skills":
        print(client.request("GET", "/api/skills")[1])
    elif ns.cmd == "receipt":
        if not ns.rest:
            sys.exit("用法: qth_api.py receipt REQUEST_ID")
        status, body = client.request("GET", "/api/bridge/receipt/" + urllib.parse.quote(ns.rest[0]))
        print(json.dumps(client.json_body(status, body, "回执"), ensure_ascii=False))
    elif ns.cmd == "lanzou-save":
        if not ns.rest:
            sys.exit("用法: qth_api.py lanzou-save OPERATION_ID [--worker-id ID]")
        status, body = client.request("GET", "/api/lanzou/jobs/" + urllib.parse.quote(ns.rest[0]))
        job = client.json_body(status, body, "蓝奏任务")
        if job.get("state") != "succeeded" or (job.get("verification") or {}).get("ok") is not True:
            sys.exit("蓝奏任务尚未完全核验，禁止写入草稿：" + str(job.get("state")))
        if not isinstance(job.get("links"), list) or not job["links"] or not job.get("draftId"):
            sys.exit("蓝奏任务缺少链接或 draftId")
        links = [{**link, "files": [{k: f[k] for k in ("name", "size", "fileId") if k in f} for f in link["files"]]}
                 for link in job["links"]]
        result = client.call("set_download_links", {"links": links}, draft_id=job["draftId"],
                             worker_id=ns.worker_id, request_id=ns.request_id or ("lanzou-save:" + ns.rest[0]))
        print(json.dumps(result, ensure_ascii=False))
    elif ns.cmd.startswith("lanzou"):
        if ns.cmd == "lanzou":
            if len(ns.rest) < 3:
                sys.exit("用法: qth_api.py lanzou DRAFT_ID OPERATION_ID FILE... [--mode combine|separate]")
            status, body = client.upload_lanzou(ns.rest[0], ns.rest[1], ns.rest[2:], ns.mode,
                                                ns.code, ns.term, ns.name)
        else:
            if not ns.rest:
                sys.exit(f"用法: qth_api.py {ns.cmd} OPERATION_ID [JSON]")
            job_path = "/api/lanzou/jobs/" + urllib.parse.quote(ns.rest[0])
            if ns.cmd == "lanzou-job":
                status, body = client.request("GET", job_path)
            elif ns.cmd == "lanzou-fallback":
                status, body = client.request("POST", job_path + "/fallback", {"reason": ns.reason})
            else:
                if len(ns.rest) < 2:
                    sys.exit("用法: qth_api.py lanzou-browser-result OPERATION_ID JSON")
                status, body = client.request("POST", job_path + "/browser-result", json.loads(ns.rest[1]))
        print(json.dumps(client.json_body(status, body, "蓝奏任务"), ensure_ascii=False))
    elif ns.cmd == "mp-create":
        if not ns.rest:
            sys.exit("用法: qth_api.py mp-create EXPORT.manifest.json [--ownership user|agent-test]")
        manifest = json.loads(pathlib.Path(ns.rest[0]).read_text(encoding="utf-8"))
        draft_id = str(manifest.get("draftId") or "")
        rev = manifest.get("rev")
        doc_hash = str(manifest.get("docHash") or "")
        meta = manifest.get("meta") or {}
        images = manifest.get("images")
        if not draft_id or not isinstance(rev, int) or len(doc_hash) != 64 or not isinstance(images, list):
            sys.exit("manifest 缺少 draftId/rev/docHash/images")
        payload = {
            "idempotencyKey": ns.idempotency_key or f"mp_{draft_id}_{rev}_{doc_hash[:12]}",
            "draftId": draft_id, "sourceRev": rev, "docHash": doc_hash,
            "exportId": manifest.get("artifactId"), "ownership": ns.ownership,
            "expected": {"title": str(meta.get("title") or ""), "author": str(meta.get("author") or ""),
                         "digest": str(meta.get("digest") or ""), "imageCount": len(images),
                         "attributionRequired": ns.attribution_required},
        }
        status, body = client.request("POST", "/api/wechat/draft-jobs", payload)
        print(json.dumps(client.json_body(status, body, "微信任务"), ensure_ascii=False))
    elif ns.cmd.startswith("mp-"):
        if not ns.rest:
            sys.exit(f"用法: qth_api.py {ns.cmd} JOB_ID [参数]")
        job_path = "/api/wechat/draft-jobs/" + urllib.parse.quote(ns.rest[0])
        if ns.cmd == "mp-state":
            status, body = client.request("GET", job_path)
        elif ns.cmd == "mp-progress":
            if len(ns.rest) < 2:
                sys.exit("用法: qth_api.py mp-progress JOB_ID STATE")
            status, body = client.request("POST", job_path + "/state", {"state": ns.rest[1]})
        else:
            if len(ns.rest) < 2:
                sys.exit(f"用法: qth_api.py {ns.cmd} JOB_ID JSON")
            suffix = "/receipt" if ns.cmd == "mp-receipt" else "/verify"
            status, body = client.request("POST", job_path + suffix, json.loads(ns.rest[1]))
        print(json.dumps(client.json_body(status, body, "微信任务"), ensure_ascii=False))
    elif ns.cmd == "doc":
        drafts = json.loads(client.request("GET", "/api/state")[1])["drafts"]
        if not drafts:
            sys.exit("工作台里没有草稿")
        draft_id = ns.rest[0] if ns.rest else drafts[0]["id"]
        print(client.request("GET", "/api/draft/" + urllib.parse.quote(draft_id))[1])
    elif ns.cmd == "call":
        if not ns.rest:
            sys.exit("用法: qth_api.py call TOOL [json]")
        args = json.loads(ns.rest[1]) if len(ns.rest) > 1 else {}
        result = client.call(ns.rest[0], args, draft_id=ns.draft_id, worker_id=ns.worker_id,
                             request_id=ns.request_id)
        print(json.dumps(result, ensure_ascii=False))
    elif ns.cmd == "export":
        out_path = ns.rest[0] if ns.rest else "/tmp/qth-export.html"
        result = client.call("export_wechat_html", timeout_ms=300000)
        html = (result.get("output") or {}).get("html", "")
        if not html:
            sys.exit("桥没有返回 html：" + json.dumps(result, ensure_ascii=False)[:300])
        pathlib.Path(out_path).write_text(html, encoding="utf-8")
        tool_result = result.get("result") or {}
        manifest = tool_result.get("manifest")
        if not isinstance(manifest, dict) or not manifest.get("docHash") or not manifest.get("htmlHash"):
            sys.exit("导出缺少有效 manifest，未生成交付记录")
        manifest_path = out_path + ".manifest.json"
        manifest_record = dict(manifest, draftId=result.get("draftId"), rev=result.get("rev"),
                               requestId=result.get("requestId"))
        pathlib.Path(manifest_path).write_text(json.dumps(manifest_record, ensure_ascii=False, indent=2),
                                               encoding="utf-8")
        print(json.dumps({"html": out_path, "manifest": manifest_path,
                          "docHash": manifest.get("docHash"), "artifactId": manifest.get("artifactId"),
                          "requestId": result.get("requestId"),
                          "bytes": len(html.encode("utf-8")),
                          "images": tool_result.get("images"), "issues": tool_result.get("issues"),
                          "draftId": result.get("draftId"), "rev": result.get("rev")}, ensure_ascii=False))


if __name__ == "__main__":
    main()
