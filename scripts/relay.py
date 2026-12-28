"""One test browser, one private loopback origin. Credentials stay inside the disposable probe."""

import base64
import json
import sys
from http.client import HTTPConnection
from pathlib import Path

state = json.loads(Path("/state/fixture.json").read_text())
for line in sys.stdin:
    request = json.loads(line)
    path = request["path"]
    if not path.startswith("/api/scl/") or ".." in path:
        raise RuntimeError("Unexpected browser request")
    body = request.get("body")
    if path == "/api/scl/session":
        teaching = json.loads(body)["teacher"]
        body = json.dumps(
            dict(
                state["teacher_credentials" if teaching else "second_credentials"],
                teacher=teaching,
            )
        )
    conn = HTTPConnection("127.0.0.1", 8083, timeout=10)
    try:
        conn.request(
            request["method"], path, body.encode() if body else None, request["headers"]
        )
        response = conn.getresponse()
        headers = {
            key: value
            for key, value in response.getheaders()
            if key.lower()
            in (
                "content-type",
                "content-security-policy",
                "referrer-policy",
                "cache-control",
                "x-content-type-options",
            )
        }
        print(
            json.dumps(
                {
                    "status": response.status,
                    "headers": headers,
                    "body": base64.b64encode(response.read()).decode(),
                }
            ),
            flush=True,
        )
    finally:
        conn.close()
