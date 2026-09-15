from __future__ import annotations

from http.client import HTTPConnection
import json
import os
import socket
import tempfile
import threading
import time
import unittest

import python_runner.server as server_module
from python_runner.server import (
    MAX_BODY_BYTES,
    MAX_RESPONSE_BYTES,
    CompilerRequestHandler,
    create_server,
    create_unix_server,
)


VALID_SOURCE = """from procharting import strategy, enter_long
strategy("HTTP")
enter_long(close > open)"""

VALID_INDICATOR_SOURCE = """from procharting import indicator, ema, plot
indicator("HTTP ribbon", overlay=True)
fast = ema(close, 9)
plot(fast)"""


class ServerTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls) -> None:
        cls.server = create_server("127.0.0.1", 0)
        cls.port = cls.server.server_address[1]
        cls.thread = threading.Thread(target=cls.server.serve_forever, daemon=True)
        cls.thread.start()

    @classmethod
    def tearDownClass(cls) -> None:
        cls.server.shutdown()
        cls.server.server_close()
        cls.thread.join(timeout=2)

    def request(
        self,
        method: str,
        path: str,
        body: bytes | None = None,
        headers: dict[str, str] | None = None,
    ) -> tuple[int, dict[str, str], dict[str, object]]:
        connection = HTTPConnection("127.0.0.1", self.port, timeout=3)
        connection.request(method, path, body=body, headers=headers or {})
        response = connection.getresponse()
        response_body = response.read()
        result_headers = {key.lower(): value for key, value in response.getheaders()}
        connection.close()
        return response.status, result_headers, json.loads(response_body or b"{}")

    def test_health(self) -> None:
        status, headers, body = self.request("GET", "/health")
        self.assertEqual(status, 200)
        self.assertEqual(
            body,
            {"status": "ok", "runtimeVersion": "python-ast-v1", "execution": "ast-only"},
        )
        self.assertNotIn("server", headers)
        self.assertEqual(headers["cache-control"], "no-store")

    def test_compile(self) -> None:
        payload = json.dumps({"source": VALID_SOURCE}).encode()
        status, headers, body = self.request(
            "POST",
            "/compile",
            payload,
            {"Content-Type": "application/json"},
        )
        self.assertEqual(status, 200)
        self.assertEqual(body["runtimeVersion"], "python-ast-v1")
        self.assertIn("enter long when", body["proscriptSource"])
        self.assertEqual(headers["x-content-type-options"], "nosniff")

    def test_compiler_error_contract(self) -> None:
        payload = json.dumps({"source": "import os"}).encode()
        status, _, body = self.request(
            "POST", "/compile", payload, {"Content-Type": "application/json"}
        )
        self.assertEqual(status, 400)
        self.assertEqual(
            set(body), {"runtimeVersion", "error", "line", "column"}
        )
        self.assertEqual(body["runtimeVersion"], "python-ast-v1")
        self.assertEqual(body["line"], 1)
        self.assertEqual(body["column"], 1)

    def test_malformed_and_non_exact_json_are_rejected(self) -> None:
        cases = (
            (b"{", "application/json"),
            (b"[]", "application/json"),
            (b'{"source":null}', "application/json"),
            (b'{"source":"x","extra":1}', "application/json"),
            (b'{"source":"x","source":"y"}', "application/json"),
            (b'{"source":"x"}', "text/plain"),
        )
        for payload, content_type in cases:
            with self.subTest(payload=payload, content_type=content_type):
                status, _, body = self.request(
                    "POST", "/compile", payload, {"Content-Type": content_type}
                )
                self.assertIn(status, {400, 415})
                self.assertEqual(
                    set(body), {"runtimeVersion", "error", "line", "column"}
                )
                self.assertEqual(body["runtimeVersion"], "python-ast-v1")

    def test_excessively_nested_non_string_source_is_a_bounded_client_error(self) -> None:
        payload = (b'{"source":' + b"[" * 1_500 + b"0" + b"]" * 1_500 + b"}")
        status, _, body = self.request(
            "POST", "/compile", payload, {"Content-Type": "application/json"}
        )
        self.assertEqual(status, 400)
        # CPython's JSON decoder changed from recursive to iterative parsing;
        # both outcomes must stay bounded and client-facing across 3.12+.
        self.assertIn(
            body["error"],
            {
                "source must be a string.",
                "Request body contains excessively nested JSON.",
            },
        )

    def test_oversized_body_is_rejected_without_parsing(self) -> None:
        payload = b"x" * (MAX_BODY_BYTES + 1)
        status, _, body = self.request(
            "POST", "/compile", payload, {"Content-Type": "application/json"}
        )
        self.assertEqual(status, 413)
        self.assertIn("limited", str(body["error"]))

    def test_huge_content_length_is_rejected_before_integer_conversion_or_read(self) -> None:
        for digits, expected_status in ((b"9" * 5_000, 413), (b"0" * 5_000, 400)):
            with self.subTest(first_digit=digits[:1]):
                connection = socket.create_connection(("127.0.0.1", self.port), timeout=3)
                connection.sendall(
                    b"POST /compile HTTP/1.1\r\n"
                    b"Host: localhost\r\n"
                    b"Content-Type: application/json\r\n"
                    + b"Content-Length: "
                    + digits
                    + b"\r\n\r\n"
                )
                response = self._read_socket_response(connection)
                connection.close()
                self.assertIn(
                    f" {expected_status} ".encode(), response.split(b"\r\n", 1)[0]
                )
                self.assertNotIn(b"Server:", response)

    def test_duplicate_content_type_header_is_rejected(self) -> None:
        payload = json.dumps({"source": VALID_SOURCE}).encode()
        connection = socket.create_connection(("127.0.0.1", self.port), timeout=3)
        connection.sendall(
            b"POST /compile HTTP/1.1\r\n"
            b"Host: localhost\r\n"
            b"Content-Type: application/json\r\n"
            b"Content-Type: application/json\r\n"
            + f"Content-Length: {len(payload)}\r\n\r\n".encode()
            + payload
        )
        response = self._read_socket_response(connection)
        connection.close()
        self.assertIn(b" 415 ", response.split(b"\r\n", 1)[0])

    def test_response_size_is_bounded(self) -> None:
        # Exercise the response guard directly without requiring the compiler to
        # allocate or produce an out-of-contract strategy.
        oversized = {"proscriptSource": "x" * MAX_RESPONSE_BYTES}
        original = CompilerRequestHandler.do_GET

        def send_oversized(handler: CompilerRequestHandler) -> None:
            handler._send_json(200, oversized)

        CompilerRequestHandler.do_GET = send_oversized
        try:
            with self.assertLogs("python_runner", level="ERROR"):
                status, _, body = self.request("GET", "/oversized-response-test")
        finally:
            CompilerRequestHandler.do_GET = original
        self.assertEqual(status, 500)
        self.assertEqual(body["error"], "Internal compiler error.")

    def test_partial_body_connection_times_out(self) -> None:
        timeout_server = create_server("127.0.0.1", 0, connection_timeout_seconds=0.1)
        timeout_thread = threading.Thread(target=timeout_server.serve_forever, daemon=True)
        timeout_thread.start()
        try:
            port = timeout_server.server_address[1]
            connection = socket.create_connection(("127.0.0.1", port), timeout=3)
            connection.sendall(
                b"POST /compile HTTP/1.1\r\n"
                b"Host: localhost\r\n"
                b"Content-Type: application/json\r\n"
                b"Content-Length: 100\r\n\r\n"
                b"{"
            )
            time.sleep(0.2)
            connection.settimeout(1)
            self.assertEqual(connection.recv(1), b"")
            connection.close()
        finally:
            timeout_server.shutdown()
            timeout_server.server_close()
            timeout_thread.join(timeout=2)

    def test_paths_and_methods(self) -> None:
        status, _, _ = self.request("GET", "/missing")
        self.assertEqual(status, 404)

        status, headers, _ = self.request("GET", "/compile")
        self.assertEqual(status, 405)
        self.assertEqual(headers["allow"], "POST")

        status, headers, _ = self.request("POST", "/health", b"")
        self.assertEqual(status, 405)
        self.assertEqual(headers["allow"], "GET")

    def test_trace_and_connect_use_safe_json_errors_without_banner(self) -> None:
        for method, path, expected_status, allowed in (
            ("TRACE", "/compile", 405, "POST"),
            ("CONNECT", "/health", 405, "GET"),
            ("TRACE", "/missing", 404, None),
        ):
            with self.subTest(method=method, path=path):
                status, headers, body = self.request(method, path)
                self.assertEqual(status, expected_status)
                self.assertEqual(
                    set(body), {"runtimeVersion", "error", "line", "column"}
                )
                self.assertNotIn("server", headers)
                self.assertEqual(headers.get("allow"), allowed)

    def test_malformed_request_line_uses_safe_json_without_reflection(self) -> None:
        marker = b"PRIVATE-MARKER"
        connection = socket.create_connection(("127.0.0.1", self.port), timeout=3)
        connection.sendall(b"GET /" + marker + b" EXTRA HTTP/1.1\r\nHost: localhost\r\n\r\n")
        response = self._read_socket_response(connection)
        connection.close()
        status_line, _, body = response.partition(b"\r\n\r\n")
        self.assertIn(b" 400 ", status_line.split(b"\r\n", 1)[0])
        self.assertNotIn(b"Server:", status_line)
        self.assertNotIn(marker, body)
        self.assertEqual(
            set(json.loads(body)), {"runtimeVersion", "error", "line", "column"}
        )

    def test_oversized_request_target_uses_safe_json_without_banner(self) -> None:
        connection = socket.create_connection(("127.0.0.1", self.port), timeout=3)
        connection.sendall(b"GET /" + b"x" * 70_000 + b" HTTP/1.1\r\nHost: localhost\r\n\r\n")
        response = self._read_socket_response(connection)
        connection.close()
        status_line, _, body = response.partition(b"\r\n\r\n")
        self.assertIn(b" 414 ", status_line.split(b"\r\n", 1)[0])
        self.assertNotIn(b"Server:", status_line)
        self.assertEqual(
            set(json.loads(body)), {"runtimeVersion", "error", "line", "column"}
        )

    def test_unexpected_compiler_error_never_reflects_exception_message(self) -> None:
        marker = "PRIVATE-SOURCE-MARKER"
        original = server_module.compile_strategy

        def fail_without_reflection(source: str) -> str:
            raise RuntimeError(marker)

        server_module.compile_strategy = fail_without_reflection
        try:
            payload = json.dumps({"source": VALID_SOURCE}).encode()
            with self.assertLogs("python_runner", level="ERROR") as logs:
                status, _, body = self.request(
                    "POST", "/compile", payload, {"Content-Type": "application/json"}
                )
        finally:
            server_module.compile_strategy = original
        self.assertEqual(status, 500)
        self.assertEqual(body["error"], "Internal compiler error.")
        self.assertNotIn(marker, "\n".join(logs.output))
        self.assertNotIn(marker, json.dumps(body))

    def test_expect_continue_is_rejected_without_waiting_for_body(self) -> None:
        connection = socket.create_connection(("127.0.0.1", self.port), timeout=3)
        connection.sendall(
            b"POST /compile HTTP/1.1\r\n"
            b"Host: localhost\r\n"
            b"Content-Type: application/json\r\n"
            b"Content-Length: 10\r\n"
            b"Expect: 100-continue\r\n\r\n"
        )
        response = self._read_socket_response(connection)
        connection.close()
        self.assertIn(b" 417 ", response.split(b"\r\n", 1)[0])
        self.assertNotIn(b" 100 ", response)

    def test_compile_admission_is_bounded_and_fails_fast(self) -> None:
        admission_server = create_server(
            "127.0.0.1", 0, max_concurrent_compilations=1
        )
        admission_thread = threading.Thread(
            target=admission_server.serve_forever, daemon=True
        )
        admission_thread.start()
        entered = threading.Event()
        release = threading.Event()
        original = server_module.compile_strategy

        def slow_compile(source: str) -> str:
            entered.set()
            if not release.wait(timeout=3):
                raise RuntimeError("test compiler was not released")
            return original(source)

        first_result: list[tuple[int, dict[str, object]]] = []

        def first_request() -> None:
            connection = HTTPConnection(
                "127.0.0.1", admission_server.server_address[1], timeout=3
            )
            payload = json.dumps({"source": VALID_SOURCE}).encode()
            connection.request(
                "POST",
                "/compile",
                body=payload,
                headers={"Content-Type": "application/json"},
            )
            response = connection.getresponse()
            first_result.append((response.status, json.loads(response.read())))
            connection.close()

        server_module.compile_strategy = slow_compile
        first_thread = threading.Thread(target=first_request, daemon=True)
        first_thread.start()
        try:
            self.assertTrue(entered.wait(timeout=1))
            started = time.monotonic()
            connection = HTTPConnection(
                "127.0.0.1", admission_server.server_address[1], timeout=3
            )
            payload = json.dumps({"source": VALID_SOURCE}).encode()
            connection.request(
                "POST",
                "/compile",
                body=payload,
                headers={"Content-Type": "application/json"},
            )
            response = connection.getresponse()
            body = json.loads(response.read())
            elapsed = time.monotonic() - started
            connection.close()
            self.assertEqual(response.status, 503)
            self.assertLess(elapsed, 0.5)
            self.assertEqual(body["runtimeVersion"], "python-ast-v1")
            self.assertEqual(body["error"], "Compiler is busy.")
        finally:
            release.set()
            first_thread.join(timeout=2)
            server_module.compile_strategy = original
            admission_server.shutdown()
            admission_server.server_close()
            admission_thread.join(timeout=2)
        self.assertEqual(first_result[0][0], 200)

    def test_unix_socket_serves_http_and_removes_only_its_own_socket(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            socket_path = os.path.join(directory, "compiler.sock")
            unix_server = create_unix_server(socket_path)
            unix_thread = threading.Thread(
                target=unix_server.serve_forever, daemon=True
            )
            unix_thread.start()
            try:
                connection = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
                connection.settimeout(3)
                connection.connect(socket_path)
                connection.sendall(
                    b"GET /health HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n\r\n"
                )
                response = self._read_socket_response(connection)
                connection.close()
                self.assertIn(b" 200 ", response.split(b"\r\n", 1)[0])
                self.assertIn(b'"runtimeVersion":"python-ast-v1"', response)
                with self.assertRaisesRegex(RuntimeError, "already listening"):
                    create_unix_server(socket_path)
            finally:
                unix_server.shutdown()
                unix_server.server_close()
                unix_thread.join(timeout=2)
            self.assertFalse(os.path.exists(socket_path))

    def test_unix_socket_replaces_stale_socket_but_preserves_regular_file(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            socket_path = os.path.join(directory, "compiler.sock")
            stale_socket = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
            stale_socket.bind(socket_path)
            stale_socket.close()

            unix_server = create_unix_server(socket_path)
            unix_server.server_close()
            self.assertFalse(os.path.exists(socket_path))

            with open(socket_path, "w", encoding="utf-8") as regular_file:
                regular_file.write("do not delete")
            with self.assertRaisesRegex(RuntimeError, "not a Unix socket"):
                create_unix_server(socket_path)
            with open(socket_path, encoding="utf-8") as regular_file:
                self.assertEqual(regular_file.read(), "do not delete")

    @staticmethod
    def _read_socket_response(connection: socket.socket) -> bytes:
        connection.settimeout(3)
        chunks: list[bytes] = []
        while True:
            chunk = connection.recv(65_536)
            if not chunk:
                break
            chunks.append(chunk)
        return b"".join(chunks)


    def test_indicator_route_lowers_an_indicator(self) -> None:
        payload = json.dumps({"source": VALID_INDICATOR_SOURCE}).encode()
        status, headers, body = self.request(
            "POST", "/compile/indicator", payload, {"Content-Type": "application/json"}
        )
        self.assertEqual(status, 200)
        self.assertEqual(headers["content-type"], "application/json; charset=utf-8")
        self.assertEqual(body["runtimeVersion"], "python-ast-v1")
        self.assertIn('indicator "HTTP ribbon"', body["proscriptSource"])
        self.assertIn("plot fast", body["proscriptSource"])

    def test_routes_do_not_accept_each_other_s_program(self) -> None:
        strategy_on_indicator_route = self.request(
            "POST",
            "/compile/indicator",
            json.dumps({"source": VALID_SOURCE}).encode(),
            {"Content-Type": "application/json"},
        )
        self.assertEqual(strategy_on_indicator_route[0], 400)

        indicator_on_strategy_route = self.request(
            "POST",
            "/compile",
            json.dumps({"source": VALID_INDICATOR_SOURCE}).encode(),
            {"Content-Type": "application/json"},
        )
        self.assertEqual(indicator_on_strategy_route[0], 400)

    def test_indicator_route_rejects_a_get(self) -> None:
        status, headers, body = self.request("GET", "/compile/indicator")
        self.assertEqual(status, 405)
        self.assertEqual(headers["allow"], "POST")
        self.assertEqual(body["error"], "Method not allowed.")

    def test_indicator_route_keeps_the_single_field_body_schema(self) -> None:
        payload = json.dumps(
            {"source": VALID_INDICATOR_SOURCE, "program": "indicator"}
        ).encode()
        status, _, body = self.request(
            "POST", "/compile/indicator", payload, {"Content-Type": "application/json"}
        )
        self.assertEqual(status, 400)
        self.assertIn("exactly one", str(body["error"]))

    def test_unknown_compile_subpath_is_not_found(self) -> None:
        status, _, body = self.request(
            "POST",
            "/compile/strategy",
            json.dumps({"source": VALID_SOURCE}).encode(),
            {"Content-Type": "application/json"},
        )
        self.assertEqual(status, 404)
        self.assertEqual(body["error"], "Not found.")


if __name__ == "__main__":
    unittest.main()
