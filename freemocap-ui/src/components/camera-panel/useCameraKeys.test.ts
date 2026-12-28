import assert from 'node:assert/strict';
import {test} from 'node:test';
import {pickedAfter} from './useCameraKeys';

test('a number key picks one camera, with Shift several, and the same one again none', () => {
    assert.deepEqual(pickedAfter([], 'a', false), ['a']);
    assert.deepEqual(pickedAfter(['a'], 'b', false), ['b']);
    assert.deepEqual(pickedAfter(['a'], 'a', false), []);
    assert.deepEqual(pickedAfter(['a'], 'b', true), ['a', 'b']);
    assert.deepEqual(pickedAfter(['a', 'b'], 'a', true), ['b']);
    assert.deepEqual(pickedAfter(['a', 'b'], 'a', false), ['a']);
});
