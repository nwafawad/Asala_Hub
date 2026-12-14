"""
HTTP Middleware and CORS Setup.

Provides request latency logging, OWASP security header injection,
and CORS origin management.
"""

import time
import gzip
import logging
from fastapi import FastAPI, Request, Response
from fastapi.middleware.cors import CORSMiddleware
from app.core.config import settings

logger = logging.getLogger("asala_hub")


async def gzip_request_decompression_middleware(request: Request, call_next):
    """
    Middleware: Decompress gzipped incoming request bodies when Content-Encoding: gzip is present.
    Allows endpoints like POST /sync to accept gzipped payloads seamlessly.
    """
    content_encoding = request.headers.get("content-encoding", "").lower()
    if "gzip" in content_encoding:
        try:
            body = await request.body()
            if body:
                decompressed_body = gzip.decompress(body)
                request._body = decompressed_body

                async def receive():
                    return {
                        "type": "http.request",
                        "body": decompressed_body,
                        "more_body": False,
                    }

                request._receive = receive
        except Exception as exc:
            logger.error(f"Failed to decompress gzipped request body: {exc}")

    return await call_next(request)




async def security_and_logging_middleware(request: Request, call_next):
    """
    HTTP Middleware:
    1. Measures request processing latency.
    2. Logs incoming HTTP request methods, paths, status codes, and execution times.
    3. Injects standard OWASP security headers into all outgoing HTTP responses.
    """
    start_time = time.time()
    response: Response = await call_next(request)
    process_time = (time.time() - start_time) * 1000

    if request.url.path.startswith(("/auth/", "/courses", "/assignments", "/admin", "/sync")):
        response.headers["Cache-Control"] = "private, no-store"

    # Inject OWASP recommended security headers
    response.headers["X-Frame-Options"] = "DENY"
    response.headers["X-Content-Type-Options"] = "nosniff"
    response.headers["Strict-Transport-Security"] = "max-age=31536000; includeSubDomains"
    response.headers["Referrer-Policy"] = "strict-origin-when-cross-origin"
    response.headers["Permissions-Policy"] = "geolocation=(), microphone=(), camera=()"

    logger.info(f"[{request.method}] {request.url.path} -> {response.status_code} ({process_time:.2f}ms)")
    return response



def setup_cors(app: FastAPI) -> None:
    """Only configured origins may make credentialed requests."""
    app.add_middleware(
        CORSMiddleware,
        allow_origins=[origin for origin in settings.allowed_hosts_list if "*" not in origin],
        allow_credentials=True,
        allow_methods=["*"],
        allow_headers=["*"],
    )
