"""Checks that Home Gym answers on this PC (ports from config.toml).

Run:  .venv\\Scripts\\python.exe ops\\check.py [--wait SECONDS]   exit 0 = Home Gym answers
      .venv\\Scripts\\python.exe ops\\check.py --ports            the ports Home Gym uses
"""
import os
import sys
import time
import urllib.error
import urllib.request

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
if ROOT not in sys.path:
    sys.path.insert(0, ROOT)

from core import config  # noqa: E402


def answers(url):
    try:
        with urllib.request.urlopen(url, timeout=3) as r:
            return r.status < 500
    except urllib.error.HTTPError as e:
        return e.code < 500
    except OSError:
        return False


def all_ports():
    return [p for p in (config.home_port(), config.outside_port()) if p and p != "0"]


def main(argv):
    if "--ports" in argv:
        print(" ".join(all_ports()))
        return 0
    wait = float(argv[argv.index("--wait") + 1]) if "--wait" in argv else 0
    end = time.time() + wait
    url = f"http://127.0.0.1:{config.home_port()}/api/health"
    while True:
        if answers(url):
            print(f"  Home Gym: ok ({url})", flush=True)
            return 0
        if time.time() >= end:
            break
        time.sleep(1)
    print(f"  Home Gym: NOT answering ({url})", flush=True)
    return 1


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
