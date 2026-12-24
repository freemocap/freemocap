import assert from 'node:assert/strict';
import {test} from 'node:test';
import {sortByCamera} from './cameraOrder';

test('videos follow the camera number, not the random ID before it', () => {
    const name = (id: string, index: number, end = '') => `2026-12-16_14-01-05.id-${id}.idx-${index}.mp4${end}`;
    assert.deepEqual(sortByCamera([name('9258', 1), name('a', 10), name('b191', 0), name('f78b', 2)]),
        [name('b191', 0), name('9258', 1), name('f78b', 2), name('a', 10)]);
    assert.deepEqual(sortByCamera([name('9', 1, '.annotated.mp4'), name('b', 0, '.annotated.mp4')])[0], name('b', 0, '.annotated.mp4'));
    assert.deepEqual(sortByCamera(['cam10.mp4', 'cam2.mp4', 'cam1.mp4']), ['cam1.mp4', 'cam2.mp4', 'cam10.mp4']);
});
