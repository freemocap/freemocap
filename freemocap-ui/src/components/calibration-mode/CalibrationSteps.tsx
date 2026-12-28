import {measureText} from '@/components/pipeline-progress/measure';
import type {TaskMeasure, TaskOperation, TaskOperationItem} from '@/services/server/transport/message-contract';
import {CALIBRATION_STAGES, PHASE_LABELS} from '@/store/slices/pipelines/pipelines-slice';
import type {CalibrationCamera} from './calibration-cameras';
import {CameraName} from './calibration-tables';

type Step = Pick<TaskOperation, 'label' | 'status'> & Partial<TaskOperation>;

/** What is known before the server has told about the job. */
const FIRST_STEPS: readonly Step[] = CALIBRATION_STAGES.map((stage, i) => ({label: PHASE_LABELS[stage], status: i ? 'waiting' : 'running'}));

/** With fewer steps the curve is still on its way to the right, instead of being squeezed together at each one. */
const CURVE_STEPS = 24;

const count = (value: number): string => value.toLocaleString('en');

/** How far each camera's video is, in the color of the camera. Without a count its worker is still loading. */
function FramesPerCamera({items, cameras}: {items: readonly TaskOperationItem[]; cameras: readonly CalibrationCamera[]}) {
    const others = items.filter(({label}) => cameras.every(({id}) => id !== label))
        .map(({label}): CalibrationCamera => ({id: label, label, color: 'var(--color-text-help)'}));
    return <div className="calibration-frames">{[...cameras, ...others].map(camera => {
        const item = items.find(({label}) => label === camera.id);
        return <div key={camera.id}>
            <CameraName camera={camera}/>
            <span><i style={{width: `${item ? 100 * item.completed / Math.max(1, item.total) : 0}%`, background: camera.color}}/></span>
            <span>{item ? `${count(item.completed)} / ${count(item.total)}` : '–'}</span>
        </div>;
    })}</div>;
}

/** Every value so far over a floor of 0, and the last one as a dot. */
function Curve({measure}: {measure: TaskMeasure}) {
    const {values} = measure, last = values.length - 1, highest = Math.max(...values) || 1;
    const x = (step: number) => 100 * step / Math.max(CURVE_STEPS, last), y = (value: number) => 100 * (1 - value / highest);
    return <div className="calibration-curve">
        <div><span>{measure.label}</span><span>{measureText(measure)}</span></div>
        <div>
            <svg viewBox="0 0 100 100" preserveAspectRatio="none" role="img" aria-label={`From ${values[0].toFixed(2)} to ${measureText(measure)}`}>
                <polyline points={values.map((value, step) => `${x(step)},${y(value)}`).join(' ')} vectorEffect="non-scaling-stroke"/>
            </svg>
            {last > 1 && <span>{measureText({...measure, values: values.slice(0, 1)})}</span>}
            <i style={{left: `${x(last)}%`, top: `${y(values[last])}%`}}/>
        </div>
    </div>;
}

const isDetecting = ({label, status}: Step): boolean => label === FIRST_STEPS[0].label && status === 'running';

function summary(step: Step): string {
    const {status, progress_fraction, total, unit, measure} = step;
    if (status === 'complete') return total ? `${count(total)} ${unit}` : measure ? measureText(measure) : '';
    if (!isDetecting(step)) return '';
    return total ? `${Math.floor(100 * (progress_fraction ?? 0))}%` : 'Starting';
}

/** What the server makes of the recording, step by step. The one at work shows what it is doing. */
export function CalibrationSteps({operations, cameras}: {operations: readonly TaskOperation[] | undefined; cameras: readonly CalibrationCamera[]}) {
    const steps: readonly Step[] = operations?.length ? operations : FIRST_STEPS;
    return <section className="calibration-steps">{steps.map(step => {
        const isRunning = step.status === 'running';
        return <div key={step.label} className={`is-${step.status}`} aria-current={isRunning ? 'step' : undefined}>
            <div><i/><span>{step.label}</span><span>{summary(step)}</span></div>
            {isDetecting(step) && <FramesPerCamera items={step.items ?? []} cameras={cameras}/>}
            {isRunning && step.measure && <Curve measure={step.measure}/>}
        </div>;
    })}</section>;
}
