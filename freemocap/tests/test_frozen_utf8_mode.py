"""The packaged server runs in UTF-8 mode, whatever the Windows code page is."""
import ast
import json
import os
from pathlib import Path
import subprocess
import sys

import pytest

SPEC = Path(__file__).resolve().parents[2] / 'freemocap.spec'

PROBE = '''import json, multiprocessing, sys
from pathlib import Path

def report(queue):
    print('SKELETON \\N{SKULL} \\N{BULLET}')
    path = Path(sys.argv[1]) / f'{multiprocessing.current_process().name}.txt'
    path.write_text('\\N{SKULL}')
    queue.put([sys.flags.utf8_mode, sys.stdout.encoding, path.read_bytes().hex()])

if __name__ == '__main__':
    multiprocessing.freeze_support()
    context = multiprocessing.get_context('spawn')
    queue = context.Queue()
    report(queue)
    results = [queue.get()]
    child = context.Process(target=report, args=(queue,))
    child.start()
    results.append(queue.get(timeout=60))
    child.join()
    print(json.dumps(results))
'''


def spec_interpreter_options() -> list:
    """The interpreter options that freemocap.spec passes to EXE."""
    calls = [node for node in ast.walk(ast.parse(SPEC.read_text(encoding='utf-8')))
             if isinstance(node, ast.Call) and getattr(node.func, 'id', None) == 'EXE']
    assert len(calls) == 1
    return [option for argument in calls[0].args if isinstance(argument, ast.List)
            for option in ast.literal_eval(argument)]


def test_spec_enables_utf8_mode():
    assert ('X utf8=1', None, 'OPTION') in spec_interpreter_options()


@pytest.mark.e2e
def test_frozen_processes_write_unicode(tmp_path):
    if os.environ.get('FREEMOCAP_RUN_FROZEN_TESTS') != '1':
        pytest.skip('Set FREEMOCAP_RUN_FROZEN_TESTS=1 to build the frozen probe')
    (tmp_path / 'probe.py').write_text(PROBE, encoding='utf-8')
    (tmp_path / 'probe.spec').write_text(f'''a = Analysis(['probe.py'])
pyz = PYZ(a.pure)
exe = EXE(pyz, a.scripts, {spec_interpreter_options()!r}, exclude_binaries=True, name='probe', console=True)
coll = COLLECT(exe, a.binaries, a.datas, name='probe')
''', encoding='utf-8')
    build = subprocess.run([sys.executable, '-m', 'PyInstaller', '--noconfirm', 'probe.spec'],
                           cwd=tmp_path, capture_output=True, text=True, errors='replace', timeout=300)
    assert build.returncode == 0, build.stdout + build.stderr
    binary = tmp_path / 'dist/probe' / ('probe.exe' if os.name == 'nt' else 'probe')
    env = {key: value for key, value in os.environ.items() if key not in ('PYTHONUTF8', 'PYTHONIOENCODING')}
    result = subprocess.run([str(binary), str(tmp_path)], env=env, capture_output=True,
                            encoding='utf-8', errors='replace', timeout=120)
    assert result.returncode == 0, result.stdout + result.stderr
    skull = '\N{SKULL}'.encode('utf-8').hex()
    assert json.loads(result.stdout.splitlines()[-1]) == [[1, 'utf-8', skull]] * 2
