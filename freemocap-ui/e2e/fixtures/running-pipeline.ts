import {store} from '../../src/store/store';
import {applyRealtimePipeline} from '../../src/store/slices/realtime/realtime-thunks';

export function markPipelineRunning(cameraGroupId: string, pipelineId: string) {
    const config = store.getState().realtime.pipelineConfig;
    const requestId = 'fixture-apply';
    store.dispatch(applyRealtimePipeline.pending(requestId, config));
    store.dispatch(applyRealtimePipeline.fulfilled({
        camera_group_id: cameraGroupId, pipeline_id: pipelineId, resolved_config: config,
    }, requestId, config));
}
