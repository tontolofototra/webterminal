#!/usr/bin/env python3
"""Bridge PTY minimal pour Webterminal en mode local (sans Docker).

Alloue un pseudo-terminal, y attache une session tmux et relaie :
  - stdin  -> PTY   (frappes du navigateur)
  - PTY   -> stdout (sortie du terminal)
  - fd 3  <- JSON de controle (ex. {"type":"resize","cols":N,"rows":M})
"""

import fcntl
import json
import os
import pty
import select
import signal
import struct
import sys
import termios

TMUX_SOCKET = "webterminal"


def set_winsize(fd, rows, cols):
    fcntl.ioctl(fd, termios.TIOCSWINSZ, struct.pack("HHHH", rows, cols, 0, 0))


def main():
    if len(sys.argv) < 4:
        sys.stderr.write("usage: pty-bridge.py <session> <cols> <rows>\n")
        return 2
    session = sys.argv[1]
    cols = max(20, int(sys.argv[2]))
    rows = max(5, int(sys.argv[3]))

    master, slave = pty.openpty()
    set_winsize(master, rows, cols)

    env = dict(os.environ)
    env["TERM"] = "xterm-256color"
    env.pop("LINES", None)
    env.pop("COLUMNS", None)

    pid = os.fork()
    if pid == 0:
        os.setsid()
        try:
            fcntl.ioctl(slave, termios.TIOCSCTTY, 0)
        except OSError:
            pass
        os.dup2(slave, 0)
        os.dup2(slave, 1)
        os.dup2(slave, 2)
        if slave > 2:
            os.close(slave)
        os.close(master)
        os.execvpe(
            "tmux",
            ["tmux", "-L", TMUX_SOCKET, "attach-session", "-t", session],
            env
        )
    os.close(slave)

    stdin_fd = 0
    ctrl_fd = 3
    ctrl_buffer = b""
    out = sys.stdout.buffer
    status = 0

    while True:
        watch = [master] + ([stdin_fd] if stdin_fd >= 0 else []) + ([ctrl_fd] if ctrl_fd >= 0 else [])
        try:
            readable, _, _ = select.select(watch, [], [])
        except (InterruptedError, OSError):
            continue
        if not readable:
            continue
        for fd in readable:
            if fd == master:
                try:
                    data = os.read(master, 65536)
                except OSError:
                    data = b""
                if not data:
                    status = 0
                    master = -1
                    break
                out.write(data)
                out.flush()
            elif fd == stdin_fd:
                try:
                    data = os.read(stdin_fd, 65536)
                except OSError:
                    data = b""
                if not data:
                    stdin_fd = -1
                    continue
                try:
                    os.write(master, data)
                except OSError:
                    pass
            elif fd == ctrl_fd:
                try:
                    chunk = os.read(ctrl_fd, 4096)
                except OSError:
                    ctrl_fd = -1
                    continue
                if not chunk:
                    ctrl_fd = -1
                    continue
                ctrl_buffer += chunk
                while b"\n" in ctrl_buffer:
                    line, ctrl_buffer = ctrl_buffer.split(b"\n", 1)
                    line = line.strip()
                    if not line:
                        continue
                    try:
                        message = json.loads(line.decode("utf-8", "replace"))
                    except ValueError:
                        continue
                    if message.get("type") == "resize":
                        new_cols = int(message.get("cols", cols))
                        new_rows = int(message.get("rows", rows))
                        cols = max(20, new_cols)
                        rows = max(5, new_rows)
                        try:
                            set_winsize(master, rows, cols)
                        except OSError:
                            pass
        if master == -1:
            break

    try:
        _, code = os.waitpid(pid, 0)
        status = os.waitstatus_to_exitcode(code)
    except OSError:
        status = 0
    return status


if __name__ == "__main__":
    sys.exit(main())