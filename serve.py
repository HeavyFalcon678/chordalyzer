"""Local dev server that stops the browser caching old JS/CSS between edits.

Usage: python3 serve.py [port]   (default 8000)
"""
import sys
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path


class NoCacheHandler(SimpleHTTPRequestHandler):
    def end_headers(self):
        self.send_header("Cache-Control", "no-store")
        super().end_headers()


port = int(sys.argv[1]) if len(sys.argv) > 1 else 8000
handler = partial(NoCacheHandler, directory=str(Path(__file__).parent))
print(f"Serving on http://localhost:{port}/ (no caching)")
ThreadingHTTPServer(("", port), handler).serve_forever()
