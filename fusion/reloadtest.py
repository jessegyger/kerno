"""Check that the add-in reloads itself from disk. Not part of the add-in.

    python reloadtest.py

Loads FusionGcadBridge.py the way the add-in does, starts it, touches the file, and
checks the bridge answers again with a new instance.
"""

import importlib.util
import os
import sys
import time
import urllib.request

HERE = os.path.dirname(os.path.abspath(__file__))
BRIDGE_DIR = os.path.join(HERE, 'FusionGcadBridge')
sys.path.insert(0, BRIDGE_DIR)

import selftest  # noqa: E402  (installs the fake adsk and its collections)

PORT = 8798


def get(path):
    with urllib.request.urlopen('http://127.0.0.1:%d%s' % (PORT, path), timeout=10) as response:
        return response.read().decode('utf-8')


def main():
    selftest._install_fake_adsk()
    os.environ['GCAD_BRIDGE_PORT'] = str(PORT)

    spec = importlib.util.spec_from_file_location('bridge_addin', os.path.join(BRIDGE_DIR, 'FusionGcadBridge.py'))
    module = importlib.util.module_from_spec(spec)
    sys.modules['bridge_addin'] = module
    spec.loader.exec_module(module)
    module.run(None)

    for _ in range(50):
        try:
            print('first start:', get('/health'))
            break
        except Exception:
            time.sleep(0.1)
    else:
        print('FAIL: never answered')
        return 1

    before = module._bridge
    # Touch the file so the watchdog sees a change.
    time.sleep(0.2)
    os.utime(os.path.join(BRIDGE_DIR, 'FusionGcadBridge.py'), None)
    for _ in range(60):
        time.sleep(0.2)
        if getattr(module, '_bridge', None) is not before:
            break
    if getattr(module, '_bridge', None) is before:
        print('FAIL: never reloaded')
        return 1

    for _ in range(50):
        try:
            print('after reload:', get('/health'))
            break
        except Exception:
            time.sleep(0.1)
    else:
        print('FAIL: not answering after the reload')
        return 1

    module.stop(None)
    print('OK: the add-in reloaded itself and kept serving')
    return 0


if __name__ == '__main__':
    sys.exit(main())
