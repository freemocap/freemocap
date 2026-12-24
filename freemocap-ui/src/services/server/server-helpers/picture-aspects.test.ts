import assert from 'node:assert/strict';
import {test} from 'node:test';
import {updatePictureAspects} from './picture-aspects';

test('follows rotation, and ignores rounding and empty pictures', () => {
    const first = updatePictureAspects({}, [{cameraId: 'a', width: 1280, height: 720}, {cameraId: 'b', width: 720, height: 1280}]);
    assert.deepEqual(first, {a: 1280 / 720, b: 720 / 1280});
    assert.equal(updatePictureAspects(first, [{cameraId: 'a', width: 321, height: 180}, {cameraId: 'b', width: 0, height: 0}]), first);
    assert.deepEqual(updatePictureAspects(first, [{cameraId: 'a', width: 720, height: 1280}]), {a: 720 / 1280, b: 720 / 1280});
    // One pixel in a tiny picture is rounding, a rotation is not.
    assert.equal(updatePictureAspects(first, [{cameraId: 'a', width: 31, height: 19}]), first);
    assert.equal(updatePictureAspects(first, [{cameraId: 'a', width: 18, height: 32}]).a, 18 / 32);
});
