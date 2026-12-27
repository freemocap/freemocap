import {useState, type ReactNode} from 'react';
import {Matrix4} from 'three';
import SettingToggleSwitch from '@/components/common/settings-layout/setting-toggle-switch';
import {transformFields, transformFromFields, TransformRepresentation} from '@/components/mocap-setup/reference-transform';
import TransformEditor from '@/components/mocap-setup/transform-editor';
import AnchoredInfo from '@/components/ui-components/AnchoredInfo';
import {useRealtimePipelineSync} from '@/hooks/useRealtimePipelineSync';
import {useAppDispatch, useAppSelector} from '@/store/hooks';
import {calibrationConfigUpdated, selectCalibration, selectCalibrationConfig, setGroundPlane} from '@/store/slices/calibration';
import {saveCalibrationTransform} from '@/store/slices/calibration/calibration-save';
import {CalibrationAlignmentMethodSchema} from '@/store/slices/calibration/calibration-types';
import {pipelineConfigUpdated} from '@/store/slices/realtime';

/** Where the origin is and which way is up. One click sets it, at any time: before the recording, during it and after it. */
export function GroundPlane({isSet, isFixed = false, children}: {isSet: boolean; isFixed?: boolean; children?: ReactNode}) {
    const dispatch = useAppDispatch();
    const {isSettingGroundPlane, groundPlaneError, keptCalibration} = useAppSelector(selectCalibration);
    const problem = groundPlaneError ?? (keptCalibration && `${keptCalibration} Only the next calibration will stand on it.`);
    return <section>
        <h3>Ground plane<AnchoredInfo title="Ground plane" text={<>
            <p>Lay the board on the ground where at least two cameras see it, and click Set Ground Plane. A corner of the board becomes the origin. Then pick it up again, and move no camera.</p>
            <p>Automatic while recording: without a click, the ground is where the board lies still the longest during the recording.</p>
        </>}/>
            <span className={`calibration-state ${isSet ? 'is-set' : ''}`}>{isSet ? 'Set' : 'Not set'}</span></h3>
        {!isFixed && <button type="button" className="calibration-action is-small" aria-busy={isSettingGroundPlane}
            onClick={() => { if (!isSettingGroundPlane) void dispatch(setGroundPlane()); }}>Set Ground Plane</button>}
        {!isFixed && problem && <p className="calibration-note" role="alert">{problem}</p>}
        {children}
    </section>;
}

/** The way without a click: the finished calibration looks for the time in which the board lay still the longest. */
export function AutomaticGroundPlane() {
    const dispatch = useAppDispatch();
    const {alignmentMethod} = useAppSelector(selectCalibrationConfig);
    return <div className="calibration-row">
        <span>Automatic while recording</span>
        <SettingToggleSwitch label="Automatic while recording" isToggled={alignmentMethod !== null}
            onToggle={finds => dispatch(calibrationConfigUpdated({
                alignmentMethod: finds ? CalibrationAlignmentMethodSchema.enum.charuco : null,
            }))}/>
    </div>;
}

const rounded = (values: number[]): string => values.map(value => Number(value.toFixed(1))).join(', ');

/** Turns and moves the calibration in use against its ground plane. It is only a view of it until it is saved with it. */
export function GroundPlaneOffset() {
    const dispatch = useAppDispatch();
    const [isEditing, setIsEditing] = useState(false);
    const {pipelineConfig, aggregatorConfig, applyOrUpdatePipelineConfig, isLoading} = useRealtimePipelineSync();
    const {loadedCalibration, isSaving, loadRequestId} = useAppSelector(selectCalibration);
    if (!loadedCalibration) return null;
    const busy = isLoading || isSaving || Boolean(loadRequestId);
    const matrix = aggregatorConfig.reference_transform
        ? transformFromFields(aggregatorConfig.reference_transform.matrix, TransformRepresentation.Matrix) : null;
    const apply = (offset: Matrix4 | null) => {
        if (busy) return;
        const config = {...pipelineConfig, aggregator_config: {
            ...aggregatorConfig, calibration_toml_path: loadedCalibration.path,
            reference_transform: offset ? {matrix: transformFields(offset, TransformRepresentation.Matrix)} : null,
        }};
        // The 3D view moves at once, and not only when live tracking has taken it over.
        dispatch(pipelineConfigUpdated(config));
        applyOrUpdatePipelineConfig(config);
        setIsEditing(false);
    };
    const [x, y, z, ...turns] = matrix ? transformFields(matrix, TransformRepresentation.Euler) : [];
    return <>
        <div className="calibration-row"><span>Reference frame offset</span>
            <span className="calibration-offset">
                {matrix ? <output>{rounded([x, y, z])} mm{turns.some(turn => Math.abs(turn) >= .05) && <><br/>{rounded(turns)}°</>}</output> : 'None'}
                <button type="button" className="calibration-link" onClick={() => setIsEditing(true)}>Edit…</button>
            </span></div>
        {matrix && <div className="calibration-ways-out">
            <button type="button" className="calibration-action is-small" aria-busy={isSaving}
                onClick={() => void dispatch(saveCalibrationTransform())}>Save to Calibration</button>
            <button type="button" className="calibration-action is-small" onClick={() => apply(null)}>Reset Offset</button>
        </div>}
        {isEditing && <TransformEditor initialMatrix={matrix ?? new Matrix4()} onAccept={apply} onClose={() => setIsEditing(false)}/>}
    </>;
}
