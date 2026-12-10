"""Web security helpers: home vs outside detection, session cookies, and IP brute-force lockout."""
import time
from datetime import timedelta

from flask import current_app, request
from flask.sessions import SecureCookieSessionInterface


def is_outside():
    """True when the request arrived via reverse proxy on the app's outside port (127.0.0.1 only)."""
    return str(request.environ.get("SERVER_PORT")) == str(current_app.config["OUTSIDE_PORT"])


class SessionCookies(SecureCookieSessionInterface):
    """Session cookie is Secure on HTTPS (outside via reverse proxy) and plain HTTP on home Wi-Fi."""

    def get_cookie_secure(self, app):
        return is_outside()


def set_up_sessions(app, cookie_name, outside_port, secret=None):
    """Configure HttpOnly, SameSite=Lax, 180-day persistent sessions and outside port detection."""
    if secret:
        app.secret_key = secret
    app.session_interface = SessionCookies()
    app.config.update(
        OUTSIDE_PORT=str(outside_port),
        SESSION_COOKIE_NAME=cookie_name,
        SESSION_COOKIE_HTTPONLY=True,
        SESSION_COOKIE_SAMESITE="Lax",
        PERMANENT_SESSION_LIFETIME=timedelta(days=180),
    )


def client_ip():
    """Visitor IP address (honors the reverse proxy's X-Client-IP header when accessed from outside)."""
    if is_outside():
        return request.headers.get("X-Client-IP") or "unknown"
    return request.remote_addr or "unknown"


class Lockout:
    """Rate-limit failed login/signup attempts per client IP."""

    def __init__(self, tries=5, seconds=15 * 60, failure_delay=1.0):
        self.tries = tries
        self.seconds = seconds
        self.failure_delay = failure_delay
        self.failed = {}

    def locked_out(self):
        now, ip = time.time(), client_ip()
        recent = [t for t in self.failed.get(ip, []) if now - t < self.seconds]
        self.failed[ip] = recent
        return len(recent) >= self.tries

    def count_failure(self):
        self.failed.setdefault(client_ip(), []).append(time.time())
        if self.failure_delay > 0:
            time.sleep(self.failure_delay)
