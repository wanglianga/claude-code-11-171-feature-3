"""以受控样本方式托管构建产物：真实静态服务 + 附件自带的可控等待。

用法：
    python verify/serve_sample.py [前端构建目录] [端口]
默认目录为 frontend/dist，端口 0（自动分配）。打印环回地址到 stdout，
与附件 lab.py 的 delay_ms 语义一致：/sample/one.json 延迟 200ms、/sample/two.json 延迟 25ms。
"""
import json
import sys
import threading
import time
from contextlib import contextmanager
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
MANIFEST_PATH = ROOT / "frontend" / "sample" / "lab.json"


def make_handler(root: Path, manifest: dict):
    class Handler(SimpleHTTPRequestHandler):
        def __init__(self, *args):
            super().__init__(*args, directory=str(root))

        def log_message(self, fmt, *args):
            pass

        def guess_type(self, path):
            mime = super().guess_type(path)
            return mime + "; charset=utf-8" if mime == "text/plain" else mime

        def do_GET(self):
            delay = manifest.get("delay_ms", {}).get(self.path.split("?")[0], 0)
            if delay:
                time.sleep(delay / 1000)
            try:
                super().do_GET()
            except (BrokenPipeError, ConnectionAbortedError, ConnectionResetError):
                return

        def end_headers(self):
            self.send_header("Cache-Control", "no-store")
            for name, value in manifest.get("headers", {}).get(
                    self.path.split("?")[0], {}).items():
                self.send_header(name, value)
            super().end_headers()

    return Handler


def serve(root: Path, port: int = 0):
    manifest = json.loads(MANIFEST_PATH.read_text(encoding="utf-8"))
    server = ThreadingHTTPServer(("127.0.0.1", port), make_handler(root, manifest))
    print(f"http://127.0.0.1:{server.server_port}", flush=True)
    server.serve_forever()


if __name__ == "__main__":
    root = Path(sys.argv[1]) if len(sys.argv) > 1 else ROOT / "frontend" / "dist"
    port = int(sys.argv[2]) if len(sys.argv) > 2 else 0
    serve(root, port)
