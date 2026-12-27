import assert from 'node:assert/strict';
import {test} from 'node:test';
import {toStoredEvent} from '@/services/server/server-helpers/pipeline-timing-store';
import {
    classifyTaskCategory,
    linkParents,
    orderTasksParentsBeforeChildren,
    taskLabel,
    timelineIndent,
    isTrackerSpan,
} from './pipelineTaskTopology';
import {realtimeFrame} from './__fixtures__/realtime-frame';

test('tracker spans nest two levels deep under the stages of freemocap', () => {
    const events = realtimeFrame(7).map(toStoredEvent);
    assert.deepEqual(events.map(e => [e.stage, isTrackerSpan(e), timelineIndent(e), classifyTaskCategory(e)]), [
        ['charuco_detection', false, 1, 'capture'],
        ['frame_read', false, 0, 'tracking'],
        ['predict_batch', false, 0, 'tracking'],
        ['wholebody.inference', true, 2, 'tracking'],
        ['person.inference', true, 2, 'tracking'],
        ['pipeline.run', true, 1, 'tracking'],
        ['crop.run', true, 2, 'tracking'],
    ]);
    assert.equal(taskLabel(events[0]), 'F7 · cam0 · ChArUco detection');
    assert.equal(taskLabel(events[4]), 'F7 · person.inference');
    assert.equal(taskLabel(events[5]), 'F7 · Tracker run (pipeline.run)');
});

test('parents: tracker spans keep the server link to pipeline.run, which goes under its frame predict_batch, under frame_read', () => {
    const linked = linkParents([...realtimeFrame(7), ...realtimeFrame(8, 40)].map(toStoredEvent));
    const parent = (taskId: string) => linked.find(e => e.taskId === taskId)!.parentTaskIds;
    assert.deepEqual(parent('p1:8:batch:skeleton_inference:pipeline.run'), ['8:batch:skeleton_inference:predict_batch']);
    assert.deepEqual(parent('8:batch:skeleton_inference:predict_batch'), ['8:batch:skeleton_inference:frame_read']);
    assert.deepEqual(parent('p1:8:batch:skeleton_inference:person.inference'), ['p1:8:batch:skeleton_inference:pipeline.run']);
    assert.deepEqual(parent('8:batch:skeleton_inference:frame_read'), []);
    assert.deepEqual(parent('8:cam0:camera:charuco_detection'), []);
});

test('rows put each parent directly above its children, in start order within a frame', () => {
    const ordered = orderTasksParentsBeforeChildren(linkParents([...realtimeFrame(8, 40), ...realtimeFrame(7)].map(toStoredEvent)));
    assert.deepEqual(ordered.slice(0, 7).map(e => e.stage), [
        'charuco_detection', 'frame_read', 'predict_batch', 'pipeline.run', 'person.inference', 'crop.run', 'wholebody.inference']);
    assert.deepEqual(ordered.slice(7).map(e => e.frameNumber), Array(7).fill(8));
});

test('the detections of a camera go under the total of that camera', () => {
    const [charuco] = realtimeFrame(7);
    const total = {...charuco, stage: 'total_camera_node', task_id: '7:cam0:camera:total_camera_node'};
    const other = {...total, camera_id: 'cam1', task_id: '7:cam1:camera:total_camera_node'};
    const linked = linkParents([charuco, other, total].map(toStoredEvent));
    assert.deepEqual(linked.map(e => [timelineIndent(e), e.parentTaskIds]), [[1, [total.task_id]], [0, []], [0, []]]);
});
