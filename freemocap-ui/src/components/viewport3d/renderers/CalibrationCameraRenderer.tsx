import {useEffect, useMemo} from 'react';
import {BufferAttribute, BufferGeometry, CanvasTexture, Color} from 'three';
import type {CalibrationView, CalibrationViewCamera} from '../helpers/calibration-view';
import {useViewportState} from '../scene/ViewportStateContext';
import {CameraFigure} from './CameraFigure';

function dot(): CanvasTexture {
    const canvas = new OffscreenCanvas(32, 32), context = canvas.getContext('2d')!;
    context.fillStyle = 'white';
    context.arc(16, 16, 15, 0, 2 * Math.PI);
    context.fill();
    return new CanvasTexture(canvas as unknown as HTMLCanvasElement);
}
const DOT = dot();

/** Where single frames of the recording put the camera. The tighter they lie, the better its place is known. */
function PositionEstimates({positions, color}: {positions: Float32Array; color: Color}) {
    const geometry = useMemo(() => new BufferGeometry().setAttribute('position', new BufferAttribute(positions, 3)), [positions]);
    useEffect(() => () => geometry.dispose(), [geometry]);
    return <points geometry={geometry}>
        <pointsMaterial map={DOT} alphaTest={0.4} color={color} size={3.5} sizeAttenuation={false} transparent opacity={0.75} toneMapped={false}/>
    </points>;
}

function CalibrationCamera({camera}: {camera: CalibrationViewCamera}) {
    const color = useMemo(() => new Color(camera.color), [camera.color]);
    const shown = useMemo(() => camera.seesBoard ? color : color.clone().multiplyScalar(0.5), [color, camera.seesBoard]);
    return <>
        {camera.positionEstimates.length > 0 && <PositionEstimates positions={camera.positionEstimates} color={color}/>}
        <CameraFigure camera={camera} color={shown}/>
    </>;
}

/** The cameras of the calibration view, in the colors of their videos. */
export function CalibrationCameraRenderer({view}: {view: CalibrationView}) {
    const {statsRef} = useViewportState();
    useEffect(() => { statsRef.current.cameras = view.cameras.length; }, [view, statsRef]);
    return <group rotation={[0, 0, Math.PI / 2]}>
        {view.cameras.map(camera => <CalibrationCamera key={camera.id} camera={camera}/>)}
    </group>;
}
