import assert from 'node:assert/strict';
import {test} from 'node:test';
import {createDefaultCameraConfig, imageAspect, ROTATION_OPTIONS} from './cameras-types';

test('a camera on its side delivers images that are higher than wide', () => {
    const config = {...createDefaultCameraConfig('a', 0, 'Camera'), resolution: {width: 1280, height: 720}};
    assert.deepEqual(ROTATION_OPTIONS.map(rotation => imageAspect({...config, rotation})), [16 / 9, 9 / 16, 16 / 9, 9 / 16]);
});
