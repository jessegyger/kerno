"""A build that will not load must leave the running bridge up. Not part of the add-in.

    python reloadfailtest.py
"""

import importlib.util
import os
import shutil
import sys
import time
import urllib.request

HERE = os.path.dirname(os.path.abspath(__file__))
BRIDGE_DIR = os.path.join(HERE, 'FusionGcadBridge')
sys.path.insert(0, BRIDGE_DIR)

import selftest  # noqa: E402

PORT = 8797
COPY = os.path.join(HERE, 'FusionGcadBridge_broken', 'FusionGcadBridge.py')


def health():
    with urllib.request.urlopen('http://127.0.0.1:%d/health' % PORT, timeout=5) as response:
        return response.read().decode('utf-8')


def main():
    selftest._install_fake_adsk()
    os.environ['GCAD_BRIDGE_PORT'] = str(PORT)

    os.makedirs(os.path.dirname(COPY), exist_ok=True)
    shutil.copyfile(os.path.join(BRIDGE_DIR, 'FusionGcadBridge.py'), COPY)

    spec = importlib.util.spec_from_file_location('bridge_addin_broken', COPY)
    module = importlib.util.module_from_spec(spec)
    sys.modules['bridge_addin_broken'] = module
    spec.loader.exec_module(module)
    module.run(None)

    for _ in range(50):
        try:
            print('started:', health())
            break
        except Exception:
            time.sleep(0.1)
    else:
        print('FAIL: never answered')
        return 1

    before = module._bridge
    # Break the file on disk, then let the watchdog notice.
    with open(COPY, 'w', encoding='utf-8') as handle:
        handle.write('this is not python(\n')
    time.sleep(6)

    try:
        print('after a broken build:', health())
    except Exception as error:
        print('FAIL: the broken build took the bridge down: %s' % error)
        return 1

    if getattr(module, '_bridge', None) is not before:
        print('OFF: the bridge was replaced by a broken build')
        return 1

    print('OK: a build that will not import leaves the running bridge alone')
    module.stop(None)
    return 0


if __name__ == '__main__':
    sys.exit(main())
