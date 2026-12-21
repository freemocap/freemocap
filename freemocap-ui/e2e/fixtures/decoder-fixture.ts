import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';

export function ensureDecoderFixture(): string {
    const fixturePath = resolve('../.test-artifacts/decoder-fixtures/numbered-bframes.mp4');
    if (existsSync(fixturePath)) return fixturePath;
    const python = process.env.FREEMOCAP_TEST_PYTHON
        ?? resolve(process.platform === 'win32' ? '../.venv/Scripts/python.exe' : '../.venv/bin/python');
    execFileSync(python, [resolve('e2e/fixtures/create_decoder_fixture.py')], { stdio: 'inherit' });
    return fixturePath;
}
