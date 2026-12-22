import assert from 'node:assert/strict';
import {test} from 'node:test';
import {renderToStaticMarkup} from 'react-dom/server';
import {Provider} from 'react-redux';
import {store} from '@/store';
import {loadRecordingCalibrationDefault} from '@/store/slices/calibration';
import {useProcessingPlan} from './useProcessingPlan';

function Preview() {
    const {failure} = useProcessingPlan('C:/recording', {startStage: 'observations', stopStage: 'filtering'} as never);
    return <p>rendered{failure}</p>;
}

test('the plan preview renders while the calibration of the recording loads', () => {
    store.dispatch(loadRecordingCalibrationDefault.pending('load-1', 'C:/recording'));
    assert.equal(store.getState().calibration.loadRequestId, 'load-1');
    assert.match(renderToStaticMarkup(<Provider store={store}><Preview/></Provider>), /rendered/);
});
