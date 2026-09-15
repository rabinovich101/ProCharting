"""Small stdlib HTTP boundary for the AST-only strategy compiler."""

from __future__ import annotations

from dataclasses import dataclass
from http import HTTPStatus
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import errno
import json
import logging
import os
import socket
import stat
from socketserver import ThreadingMixIn, UnixStreamServer
import threading
from typing import Any

from .compiler import CompilerError, RUNTIME_VERSION, compile_indicator, compile_strategy


# One compiler per route. A strategy and an indicator share the series grammar
# but not their declarations, so the route -- not a body field -- selects which
# program the source is validated as, and the request schema stays exactly
# `{"source": "..."}`.
COMPILE_ROUTES = {
    "/compile": "strategy",
    "/compile/indicator": "indicator",
}

MAX_BODY_BYTES = 100 * 1024
MAX_RESPONSE_BYTES = 64 * 1024
CONNECTION_TIMEOUT_SECONDS = 5.0
MAX_CONCURRENT_COMPILATIONS = 4
LOGGER = logging.getLogger("python_runner")


def _compile_source(program_kind: str, source: str) -> str:
    """Lower source as the program kind the route selected."""

    if program_kind == "indicator":
        return compile_indicator(source)
    return compile_strategy(source)


class _DuplicateKeyError(ValueError):
    pass


def _strict_object(pairs: list[tuple[str, Any]]) -> dict[str, Any]:
    result: dict[str, Any] = {}
    for key, value in pairs:
        if key in result:
            # The accepted schema contains one known field, so reflecting an
            # arbitrary (potentially huge or sensitive) key adds no value.
            raise _DuplicateKeyError("JSON object contains a duplicate field.")
        result[key] = value
    return result


def _reject_json_constant(value: str) -> None:
    raise ValueError(f"Non-standard JSON constant {value} is not allowed.")


class CompilerRequestHandler(BaseHTTPRequestHandler):
    """HTTP handler that exposes no Python implementation banner."""

    protocol_version = "HTTP/1.1"

    def send_response(self, code: int, message: str | None = None) -> None:
        # BaseHTTPRequestHandler adds Python's Server banner here. Deliberately
        # send only the status line; response-specific headers follow below.
        self.log_request(code)
        self.send_response_only(code, message)

    def send_error(
        self,
        code: int,
        message: str | None = None,
        explain: str | None = None,
    ) -> None:
        """Replace BaseHTTPRequestHandler's identifying, reflective HTML errors."""

        status = int(code)
        if status == HTTPStatus.NOT_IMPLEMENTED:
            # BaseHTTPRequestHandler reaches this branch for methods without a
            # do_* implementation (including TRACE and CONNECT). Preserve the
            # API's route semantics rather than returning its default 501 HTML.
            if getattr(self, "path", "") == "/health":
                self._method_not_allowed("GET")
            elif getattr(self, "path", "") in COMPILE_ROUTES:
                self._method_not_allowed("POST")
            else:
                self._not_found()
            return

        safe_messages = {
            HTTPStatus.BAD_REQUEST: "Bad request.",
            HTTPStatus.REQUEST_URI_TOO_LONG: "Request target is too long.",
            HTTPStatus.REQUEST_HEADER_FIELDS_TOO_LARGE: "Request headers are too large.",
            HTTPStatus.HTTP_VERSION_NOT_SUPPORTED: "HTTP version is not supported.",
        }
        # parse_request() still has HTTP/0.9 as its default while rejecting
        # some malformed request lines. Select our actual response protocol so
        # these failures receive a normal JSON status line and headers.
        if getattr(self, "request_version", "HTTP/0.9") == "HTTP/0.9":
            self.request_version = self.protocol_version
        self._send_error(status, safe_messages.get(status, "Request rejected."))

    def log_message(self, format: str, *args: object) -> None:
        # Never pass request paths, headers, or source through the base logger.
        return

    def log_request(self, code: int | str = "-", size: int | str = "-") -> None:
        raw_method = getattr(self, "command", "") or ""
        method = "".join(character for character in raw_method if character.isalnum())[:16]
        LOGGER.info("compiler_request method=%s status=%s bytes=%s", method or "UNKNOWN", code, size)

    def handle_expect_100(self) -> bool:
        # The request is always small and local. Reject the extra handshake so
        # an unauthenticated client cannot reserve a handler while withholding
        # the body after a provisional response.
        self._send_error(HTTPStatus.EXPECTATION_FAILED, "Expect is not supported.")
        return False

    def do_GET(self) -> None:
        if self.path == "/health":
            self._send_json(
                200,
                {"status": "ok", "runtimeVersion": RUNTIME_VERSION, "execution": "ast-only"},
            )
            return
        if self.path in COMPILE_ROUTES:
            self._method_not_allowed("POST")
            return
        self._not_found()

    def do_POST(self) -> None:
        if self.path == "/health":
            self._method_not_allowed("GET")
            return
        program_kind = COMPILE_ROUTES.get(self.path)
        if program_kind is None:
            self._not_found()
            return

        try:
            request = self._read_request_json()
            if set(request) != {"source"}:
                raise CompilerError('JSON body must contain exactly one "source" field.')
            source = request["source"]
            if not isinstance(source, str):
                raise CompilerError("source must be a string.")
        except CompilerError as error:
            self._send_json(400, error.as_dict())
            return
        except _DuplicateKeyError as error:
            self._send_error(400, str(error))
            return
        except (json.JSONDecodeError, UnicodeDecodeError, ValueError):
            self._send_error(400, "Request body must be valid UTF-8 JSON.")
            return
        except RecursionError:
            self._send_error(400, "Request body contains excessively nested JSON.")
            return
        except _RequestError as error:
            self._send_error(error.status, error.message)
            return
        except TimeoutError:
            # A per-connection deadline closes partial request bodies without
            # logging their contents or attempting another blocking write.
            self.close_connection = True
            return
        except Exception as error:
            LOGGER.error("compiler_request internal_error type=%s", type(error).__name__)
            self._send_error(500, "Internal compiler error.")
            return

        admissions = self.server.compiler_admissions  # type: ignore[attr-defined]
        if not admissions.acquire(blocking=False):
            self._send_error(
                HTTPStatus.SERVICE_UNAVAILABLE,
                "Compiler is busy.",
                {"Retry-After": "1"},
            )
            return
        try:
            try:
                proscript_source = _compile_source(program_kind, source)
            except CompilerError as error:
                self._send_json(400, error.as_dict())
                return
            except Exception as error:
                # Exception messages can accidentally contain user-controlled AST
                # values. Log only the class and return a fixed response.
                LOGGER.error("compiler_request internal_error type=%s", type(error).__name__)
                self._send_error(500, "Internal compiler error.")
                return

            self._send_json(200, {"proscriptSource": proscript_source})
        finally:
            admissions.release()

    def do_HEAD(self) -> None:
        if self.path == "/health":
            self._method_not_allowed("GET", include_body=False)
        elif self.path in COMPILE_ROUTES:
            self._method_not_allowed("POST", include_body=False)
        else:
            self._not_found(include_body=False)

    def do_PUT(self) -> None:
        self._unsupported_method()

    def do_PATCH(self) -> None:
        self._unsupported_method()

    def do_DELETE(self) -> None:
        self._unsupported_method()

    def do_OPTIONS(self) -> None:
        self._unsupported_method()

    def _unsupported_method(self) -> None:
        if self.path == "/health":
            self._method_not_allowed("GET")
        elif self.path in COMPILE_ROUTES:
            self._method_not_allowed("POST")
        else:
            self._not_found()

    def _read_request_json(self) -> dict[str, Any]:
        if self.headers.get("Transfer-Encoding") is not None:
            raise _RequestError(400, "Transfer-Encoding is not supported.")
        lengths = self.headers.get_all("Content-Length", failobj=[])
        if len(lengths) != 1:
            raise _RequestError(400, "Exactly one Content-Length header is required.")
        length_text = lengths[0]
        if not length_text or any(character not in "0123456789" for character in length_text):
            raise _RequestError(400, "Content-Length must be a non-negative integer.")
        normalized_length = length_text.lstrip("0") or "0"
        if len(normalized_length) > len(str(MAX_BODY_BYTES)):
            raise _RequestError(413, f"Request body is limited to {MAX_BODY_BYTES} bytes.")
        length = int(normalized_length)
        if length > MAX_BODY_BYTES:
            raise _RequestError(413, f"Request body is limited to {MAX_BODY_BYTES} bytes.")

        content_types = self.headers.get_all("Content-Type", failobj=[])
        if len(content_types) != 1:
            raise _RequestError(415, "Exactly one Content-Type header is required.")
        content_type = content_types[0].split(";", 1)[0].strip().lower()
        if content_type != "application/json":
            raise _RequestError(415, "Content-Type must be application/json.")
        body = self.rfile.read(length)
        if len(body) != length:
            raise _RequestError(400, "Request body ended before Content-Length bytes were received.")
        decoded = body.decode("utf-8", errors="strict")
        value = json.loads(
            decoded,
            object_pairs_hook=_strict_object,
            parse_constant=_reject_json_constant,
        )
        if not isinstance(value, dict):
            raise CompilerError("JSON body must be an object.")
        return value

    def _method_not_allowed(self, allowed: str, *, include_body: bool = True) -> None:
        self._send_error(405, "Method not allowed.", {"Allow": allowed}, include_body=include_body)

    def _not_found(self, *, include_body: bool = True) -> None:
        self._send_error(404, "Not found.", include_body=include_body)

    def _send_error(
        self,
        status: int,
        message: str,
        extra_headers: dict[str, str] | None = None,
        *,
        include_body: bool = True,
    ) -> None:
        self._send_json(
            status,
            {"error": message, "line": None, "column": None},
            extra_headers,
            include_body=include_body,
        )

    def _send_json(
        self,
        status: int,
        value: dict[str, Any],
        extra_headers: dict[str, str] | None = None,
        *,
        include_body: bool = True,
    ) -> None:
        response_value = {"runtimeVersion": RUNTIME_VERSION, **value}
        response_value["runtimeVersion"] = RUNTIME_VERSION
        payload = json.dumps(
            response_value, ensure_ascii=True, separators=(",", ":")
        ).encode("utf-8")
        if len(payload) > MAX_RESPONSE_BYTES:
            LOGGER.error("compiler_response exceeded size limit")
            status = HTTPStatus.INTERNAL_SERVER_ERROR
            payload = json.dumps(
                {
                    "runtimeVersion": RUNTIME_VERSION,
                    "error": "Internal compiler error.",
                    "line": None,
                    "column": None,
                },
                separators=(",", ":"),
            ).encode("utf-8")
            extra_headers = None
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(payload)))
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Connection", "close")
        if extra_headers:
            for name, header_value in extra_headers.items():
                self.send_header(name, header_value)
        self.end_headers()
        self.close_connection = True
        if include_body:
            self.wfile.write(payload)


@dataclass(frozen=True, slots=True)
class _RequestError(Exception):
    status: int
    message: str


class _CompilerServerMixin:
    daemon_threads = True
    allow_reuse_address = True

    def _configure(
        self, connection_timeout_seconds: float, max_concurrent_compilations: int
    ) -> None:
        if connection_timeout_seconds <= 0:
            raise ValueError("connection_timeout_seconds must be greater than zero")
        if max_concurrent_compilations <= 0:
            raise ValueError("max_concurrent_compilations must be greater than zero")
        self.connection_timeout_seconds = connection_timeout_seconds
        self.compiler_admissions = threading.BoundedSemaphore(
            max_concurrent_compilations
        )

    def get_request(self) -> tuple[socket.socket, Any]:
        request, client_address = super().get_request()  # type: ignore[misc]
        request.settimeout(self.connection_timeout_seconds)
        return request, client_address

    def handle_error(self, request: socket.socket, client_address: Any) -> None:
        # socketserver's default writes a traceback and peer details to stderr.
        # Neither is appropriate for this source-processing boundary.
        LOGGER.error("compiler_request transport_error")


class CompilerHTTPServer(_CompilerServerMixin, ThreadingHTTPServer):
    def __init__(
        self,
        server_address: tuple[str, int],
        request_handler_class: type[CompilerRequestHandler],
        connection_timeout_seconds: float = CONNECTION_TIMEOUT_SECONDS,
        max_concurrent_compilations: int = MAX_CONCURRENT_COMPILATIONS,
    ) -> None:
        self._configure(connection_timeout_seconds, max_concurrent_compilations)
        super().__init__(server_address, request_handler_class)


class CompilerUnixHTTPServer(_CompilerServerMixin, ThreadingMixIn, UnixStreamServer):
    def __init__(
        self,
        socket_path: str,
        request_handler_class: type[CompilerRequestHandler],
        connection_timeout_seconds: float = CONNECTION_TIMEOUT_SECONDS,
        max_concurrent_compilations: int = MAX_CONCURRENT_COMPILATIONS,
    ) -> None:
        self._socket_identity: tuple[int, int] | None = None
        self._configure(connection_timeout_seconds, max_concurrent_compilations)
        super().__init__(socket_path, request_handler_class)

    def server_bind(self) -> None:
        super().server_bind()
        socket_path = str(self.server_address)
        socket_details = os.lstat(socket_path)
        self._socket_identity = (socket_details.st_dev, socket_details.st_ino)
        os.chmod(socket_path, 0o660)

    def server_close(self) -> None:
        try:
            super().server_close()
        finally:
            self._unlink_owned_socket()

    def _unlink_owned_socket(self) -> None:
        identity = self._socket_identity
        self._socket_identity = None
        if identity is None:
            return
        try:
            socket_details = os.lstat(str(self.server_address))
        except FileNotFoundError:
            return
        if (
            stat.S_ISSOCK(socket_details.st_mode)
            and (socket_details.st_dev, socket_details.st_ino) == identity
        ):
            os.unlink(str(self.server_address))


def _remove_stale_socket(socket_path: str) -> None:
    if not os.path.isabs(socket_path):
        raise ValueError("socket_path must be absolute")
    parent = os.path.dirname(socket_path)
    if not os.path.isdir(parent) or os.path.islink(parent):
        raise ValueError("socket_path parent must be an existing real directory")
    try:
        socket_details = os.lstat(socket_path)
    except FileNotFoundError:
        return
    if not stat.S_ISSOCK(socket_details.st_mode):
        raise RuntimeError("socket_path exists and is not a Unix socket")

    probe = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
    probe.settimeout(0.2)
    try:
        probe.connect(socket_path)
    except OSError as error:
        if error.errno == errno.ENOENT:
            return
        if error.errno != errno.ECONNREFUSED:
            raise RuntimeError("cannot prove that the existing Unix socket is stale") from error
    else:
        raise RuntimeError("another Python compiler is already listening")
    finally:
        probe.close()

    current_details = os.lstat(socket_path)
    if (
        not stat.S_ISSOCK(current_details.st_mode)
        or (current_details.st_dev, current_details.st_ino)
        != (socket_details.st_dev, socket_details.st_ino)
    ):
        raise RuntimeError("Unix socket changed while checking for staleness")
    os.unlink(socket_path)


def create_server(
    host: str = "0.0.0.0",
    port: int = 8080,
    *,
    connection_timeout_seconds: float = CONNECTION_TIMEOUT_SECONDS,
    max_concurrent_compilations: int = MAX_CONCURRENT_COMPILATIONS,
) -> CompilerHTTPServer:
    return CompilerHTTPServer(
        (host, port),
        CompilerRequestHandler,
        connection_timeout_seconds,
        max_concurrent_compilations,
    )


def create_unix_server(
    socket_path: str,
    *,
    connection_timeout_seconds: float = CONNECTION_TIMEOUT_SECONDS,
    max_concurrent_compilations: int = MAX_CONCURRENT_COMPILATIONS,
) -> CompilerUnixHTTPServer:
    _remove_stale_socket(socket_path)
    return CompilerUnixHTTPServer(
        socket_path,
        CompilerRequestHandler,
        connection_timeout_seconds,
        max_concurrent_compilations,
    )


def main() -> None:
    logging.basicConfig(level=os.environ.get("LOG_LEVEL", "INFO").upper())
    try:
        max_concurrent_compilations = int(
            os.environ.get(
                "MAX_CONCURRENT_COMPILATIONS", str(MAX_CONCURRENT_COMPILATIONS)
            )
        )
    except ValueError as error:
        raise SystemExit("MAX_CONCURRENT_COMPILATIONS must be an integer") from error
    if not 1 <= max_concurrent_compilations <= 32:
        raise SystemExit("MAX_CONCURRENT_COMPILATIONS must be between 1 and 32")

    socket_path = os.environ.get("PYTHON_RUNNER_SOCKET_PATH", "").strip()
    if socket_path:
        server = create_unix_server(
            socket_path,
            max_concurrent_compilations=max_concurrent_compilations,
        )
        LOGGER.info("python_runner listening transport=unix")
    else:
        host = os.environ.get("HOST", "127.0.0.1")
        try:
            port = int(os.environ.get("PORT", "8080"))
        except ValueError as error:
            raise SystemExit("PORT must be an integer") from error
        if not 1 <= port <= 65_535:
            raise SystemExit("PORT must be between 1 and 65535")

        server = create_server(
            host,
            port,
            max_concurrent_compilations=max_concurrent_compilations,
        )
        LOGGER.info("python_runner listening transport=tcp host=%s port=%d", host, port)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()


if __name__ == "__main__":
    main()
