"""Launch a built ThingPanel agent with throwaway settings and check its real API.

    python tools/smoke-agent.py out/ThingPanelAgent --version 0.1.0

Exits non-zero (and prints the agent's log) when the agent does not come up, reports another version, misses the
panel files or the Claude usage / system info endpoints, or accepts a request from a foreign browser origin.
"""
import argparse
import json
import os
import pathlib
import subprocess
import tempfile
import time
import urllib.error
import urllib.request

p = argparse.ArgumentParser()
p.add_argument('executable')
p.add_argument('--version', required=True)
p.add_argument('--port', type=int, default=18799)
args = p.parse_args()

exe = pathlib.Path(args.executable).resolve()
if os.name != 'nt':
    exe.chmod(exe.stat().st_mode | 0o111)
base = f'http://127.0.0.1:{args.port}'


def get(path):
    return json.load(urllib.request.urlopen(base + path, timeout=5))


with tempfile.TemporaryDirectory(prefix='thingpanel-smoke-') as work:
    config = pathlib.Path(work) / 'config.json'
    config.write_text(json.dumps({
        'deviceSerial': '__smoke_no_device__', 'updates': {'auto': False}, 'lan': {'enabled': False},
        'claude': {'phoneApprovals': False}, 'pages': [{'template': 'home'}], 'rules': [], 'shortcuts': [],
    }))
    with tempfile.TemporaryFile(mode='w+b') as log:
        flags = subprocess.CREATE_NO_WINDOW if os.name == 'nt' else 0
        proc = subprocess.Popen([str(exe), '--config', str(config), '--port', str(args.port)], stdout=log, stderr=log, creationflags=flags)
        try:
            deadline = time.monotonic() + 60
            while True:
                if proc.poll() is not None:
                    raise AssertionError(f'agent exited before it was ready (code {proc.returncode})')
                try:
                    state = get('/api/state')
                    pc = state.get('pc') or {}
                    if pc.get('cpu') is not None and pc.get('ramTotalGb', 0) > 0:
                        break
                except (OSError, ValueError):
                    pass
                assert time.monotonic() < deadline, 'agent not ready within 60 s'
                time.sleep(0.4)

            info = get('/api/info')
            assert info['version'] == args.version, f"version {info['version']} != {args.version}"
            catalog = get('/api/catalog')
            types = {w['type'] for w in catalog['widgets']}
            assert {'claudeusage', 'sysinfo', 'stack'} <= types, 'widget catalog incomplete'
            assert all(len(t['widgets']) <= 3 for t in catalog['templates']), 'a template has more than 3 widgets'
            assert b'W.claudeusage' in urllib.request.urlopen(base + '/panel/widgets/usage.js', timeout=5).read(), 'panel files missing'
            usage = get('/api/claude/usage')
            assert 'today' in usage and 'days' in usage, 'claude usage endpoint broken'
            sysinfo = get('/api/sysinfo')
            assert sysinfo['cores'] > 0 and sysinfo['processes'] > 0, 'sysinfo endpoint broken'
            try:
                urllib.request.urlopen(urllib.request.Request(base + '/api/settings', headers={'Origin': 'https://foreign.example'}), timeout=5)
            except urllib.error.HTTPError as e:
                assert e.code == 403, f'foreign origin got {e.code}'
            else:
                raise AssertionError('a foreign browser origin was accepted')
            print(json.dumps({'version': info['version'], 'os': info.get('os'), 'cpu': pc['cpu'], 'ramTotalGb': pc['ramTotalGb'],
                              'widgets': len(types), 'templates': len(catalog['templates']), 'claudeFound': usage.get('found'),
                              'processes': sysinfo['processes']}))
        except BaseException:
            log.seek(0)
            print(log.read().decode(errors='replace'))
            raise
        finally:
            proc.terminate()
            try:
                proc.wait(timeout=10)
            except subprocess.TimeoutExpired:
                proc.kill()
                proc.wait(timeout=5)
