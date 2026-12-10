"""Starts Home Gym on both its home port (LAN/PC) and outside port (127.0.0.1 only for a reverse proxy).

The "Home Gym" startup task runs this with pythonw (no window): output goes to logs\\serve.log
(previous run rotated to logs\\serve.old.log). start.bat runs it in a console window instead.
"""
import os
import sys

ROOT = os.path.dirname(os.path.abspath(__file__))
if ROOT not in sys.path:
    sys.path.insert(0, ROOT)

from core import config  # noqa: E402


def open_log():
    """pythonw has no console: send stdout/stderr to logs\\serve.log."""
    if sys.stdout is not None:
        return
    folder = config.logs_dir()
    os.makedirs(folder, exist_ok=True)
    log = os.path.join(folder, "serve.log")
    if os.path.exists(log):
        os.replace(log, os.path.join(folder, "serve.old.log"))
    sys.stdout = sys.stderr = open(log, "a", encoding="utf-8", buffering=1)


def build_server():
    """Create the Waitress server already bound to home_port and 127.0.0.1:outside_port."""
    from waitress.server import create_server

    from app.app import create_app

    flask_app = create_app()
    listen = f"{config.home_host()}:{config.home_port()} 127.0.0.1:{config.outside_port()}"
    return create_server(flask_app, listen=listen)


def main():
    open_log()
    server = build_server()
    from core import backups

    backups.start_daily()
    addrs = ", ".join(f"http://{h}:{p}" for h, p in server.effective_listen)
    print(f"Home Gym: {addrs}", flush=True)
    print("Running.", flush=True)
    try:
        server.run()
    except BaseException as e:
        print(f"Home Gym stopped: {e!r}", flush=True)
        os._exit(1)


if __name__ == "__main__":
    main()
