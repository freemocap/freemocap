import assert from 'node:assert/strict';
import {test} from 'node:test';

const stored = new Map<string, string>();
Object.defineProperty(globalThis, 'localStorage', {configurable: true, value: {
    getItem: (key: string) => stored.get(key) ?? null,
    setItem: (key: string, value: string) => void stored.set(key, value),
    removeItem: (key: string) => void stored.delete(key),
}});

test('the choices of live tracking are back after the app loads again', async () => {
    const {store} = await import('@/store');
    const {pipelineConfigUpdated} = await import('./realtime-slice');
    const {defaultRealtimePipelineConfig: defaults} = await import('./realtime-types');
    const {savedTrackingChoices} = await import('./tracking-choices');
    assert.deepEqual(savedTrackingChoices(defaults), defaults, 'With nothing saved, the defaults stay');

    const choice = {...defaults.camera_node_config.tracking_pipeline!,
        pipeline: 'mine@user', execution_provider: 'cuda', precision: 'fp32'};
    const reload = async (tracking_pipeline: typeof choice | null, execution_provider: 'cpu' | null) => {
        store.dispatch(pipelineConfigUpdated({...defaults,
            camera_node_config: {...defaults.camera_node_config, tracking_pipeline},
            skeleton_inference_node_config: {execution_provider},
            aggregator_config: {...defaults.aggregator_config, calibration_toml_path: 'session.toml'}}));
        await new Promise(resolve => setTimeout(resolve, 400));
        return savedTrackingChoices(defaults);
    };

    const pipeline = await reload(choice, null);
    assert.deepEqual(pipeline.camera_node_config.tracking_pipeline, choice);
    assert.equal(pipeline.aggregator_config.calibration_toml_path, null, 'The settings of a session are not saved');

    const {acceptedRealtimeSettings} = await import('./realtime-settings');
    const answer = {...defaults, camera_node_config: {...defaults.camera_node_config, tracking_pipeline: {...choice, used: {key: 'mine@user'}}}};
    assert.deepEqual(acceptedRealtimeSettings(answer, defaults).camera_node_config.tracking_pipeline, choice,
        'The contents that the server ran are not part of the choice');

    const old = await reload({...choice, pipeline: 'high_res'}, null);
    assert.deepEqual(old.camera_node_config.tracking_pipeline, {...choice, pipeline: null}, 'A name from before the keys returns to the default');

    const legacy = await reload(null, 'cpu');
    assert.equal(legacy.camera_node_config.tracking_pipeline, null, 'The legacy tracker stays on');
    assert.equal(legacy.skeleton_inference_node_config.execution_provider, 'cpu');
});
