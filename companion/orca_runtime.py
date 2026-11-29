"""Authenticated local calls to the Orca runtime used by this plugin, and where its own data lives."""
import json
import os
from pathlib import Path
import socket
import sqlite3
import stat
import sys
import uuid


def app_data(name):
    """Where desktop apps keep per-user data. `src/cli.ts` applies the same rule."""
    if sys.platform == 'darwin':
        base = Path.home() / 'Library/Application Support'
    elif sys.platform == 'win32':
        base = Path(os.getenv('APPDATA') or Path.home() / 'AppData/Roaming')
    else:
        base = Path(os.getenv('XDG_CONFIG_HOME') or Path.home() / '.config')
    return base / name


def open_library():
    """The database of links, pins and preferences that the sidebar and `orca-child-thread` share."""
    folder, before = app_data('Threadex'), app_data('Orca Project Threads')
    if not folder.exists() and before.exists():
        before.rename(folder)  # The plugin was called Project Threads before 0.15.
    folder.mkdir(mode=0o700, parents=True, exist_ok=True)
    return sqlite3.connect(folder / 'library.sqlite3', timeout=10)


def call(method, params, *, timeout=90):
    if not hasattr(socket, 'AF_UNIX') or not hasattr(os, 'getuid'):
        raise ValueError('Threadex reaches Orca through a local socket, which this system does not offer.')
    profile = Path(os.getenv('ORCA_USER_DATA_PATH') or app_data('orca'))
    metadata = json.loads((profile / 'orca-runtime.json').read_bytes())
    endpoint = Path(next(t['endpoint'] for t in metadata['transports'] if t['kind'] == 'unix'))
    # Match the CLI's local socket ownership check, including relocated sockets.
    parent = endpoint.parent.stat()
    if parent.st_uid != os.getuid() or parent.st_mode & 0o077 or not stat.S_ISSOCK(endpoint.lstat().st_mode):
        raise ValueError('Orca runtime socket is unavailable.')
    request_id = str(uuid.uuid4())
    request = dict(id=request_id, authToken=metadata['authToken'], method=method, params=params)
    with socket.socket(socket.AF_UNIX) as sock:
        sock.settimeout(timeout)
        sock.connect(str(endpoint))
        sock.sendall((json.dumps(request) + '\n').encode())
        with sock.makefile('rb') as stream:
            for line in stream:
                frame = json.loads(line)
                if '_keepalive' in frame:
                    continue
                if (frame.get('id') != request_id
                        or frame.get('_meta', {}).get('runtimeId', metadata['runtimeId']) != metadata['runtimeId']):
                    raise ValueError('Orca returned an unexpected runtime response.')
                if not frame.get('ok'):
                    error = frame.get('error') or {}
                    raise ValueError(error.get('message') or 'Orca could not complete this request.')
                return frame['result']
    raise ValueError('Orca closed the runtime connection.')

