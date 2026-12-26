import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {test} from 'node:test';
import {encode} from 'cbor-x';
import {decodeMessage, MessageDecoder} from './cbor-codec';
import type {CalibrationCheck, FrameMessage} from './message-contract';
import {TransportService} from './TransportService';

function frame(name: string): FrameMessage {
    const message = decodeMessage(readFileSync(`src/services/server/transport/__fixtures__/${name}`));
    assert.ok(message?.kind === 'frame');
    return message;
}

const plain = () => frame('message_frame_golden.bin'), checked = () => frame('message_calibration_check_golden.bin');

test('a frame says how well the loaded calibration fits and which camera to nudge', () => {
    assert.deepEqual(checked().calibration_check, {
        reprojection_error_px: 7.5, is_high: true, checked_camera_ids: [],
        nudges: [{camera_id: 'cam-golden-1', right_degrees: 1.25, up_degrees: -.5, clockwise_degrees: 0, reprojection_error_px: 2.5}],
    });
    assert.equal(plain().calibration_check, undefined);
});

test('subscribers hear of the check when it changes, not with every frame, and when it is gone', () => {
    const service = new TransportService({url: 'ws://localhost/websocket/connect'});
    const received = (message: FrameMessage) => service['handleFrame'](new MessageDecoder().decode(encode(message)) as FrameMessage);
    const heard: Array<CalibrationCheck | null> = [];
    service.subscribeToCalibrationCheck(check => heard.push(check));
    received(plain());
    assert.equal(heard.length, 0);
    received(checked());
    received(checked());
    const better = checked();
    better.calibration_check = {...better.calibration_check!, reprojection_error_px: 3};
    received(better);
    received(plain());
    received(plain());
    assert.deepEqual(heard.map(check => check?.reprojection_error_px ?? null), [7.5, 3, null]);
    received(checked());
    service.reset();
    assert.equal(heard.at(-1), null, 'a lost connection leaves nothing behind');
});
