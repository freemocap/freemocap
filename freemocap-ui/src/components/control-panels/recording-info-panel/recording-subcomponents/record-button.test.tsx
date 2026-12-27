import assert from 'node:assert/strict';
import {test} from 'node:test';
import {renderToStaticMarkup} from 'react-dom/server';
import en from '@/i18n/locales/en-english.json';
import {StartStopRecordingButton} from './StartStopRecordingButton';

const idle = {isRecording: false, isPending: false, countdown: null, recordingStartTime: null, onClick: () => undefined};
const markup = (state: Partial<Parameters<typeof StartStopRecordingButton>[0]>) => renderToStaticMarkup(<StartStopRecordingButton {...idle} {...state}/>);
/** Its classes and what it says, by the keys of the texts. */
const button = (state: Partial<Parameters<typeof StartStopRecordingButton>[0]> = {}) => {
    const [, classes, label] = /class="([^"]*)"[^>]*>(.*)<\/button>/.exec(markup(state))!;
    return `${classes} | ${label}`;
};

test('the record button looks as if it records only while it does', () => {
    assert.equal(button(), 'record-button | startRecordingButton');
    assert.equal(button({isNextStep: true}), 'record-button is-next | startRecordingButton');
    assert.equal(button({isPending: true}), 'record-button is-pending | starting');
    assert.equal(button({countdown: 3}), 'record-button is-pending | startingIn');
    assert.match(button({isRecording: true}), /^record-button is-recording \| stopRecordingButton<time>00:00<\/time>$/);
    assert.equal(button({isRecording: true, isPending: true}), 'record-button is-recording is-pending | stopping');
    assert.doesNotMatch(markup({isPending: true}), /disabled/, 'a click is always sent, and the server decides');
    assert.equal(en.startRecordingButton, 'Start Mocap Recording');
});
