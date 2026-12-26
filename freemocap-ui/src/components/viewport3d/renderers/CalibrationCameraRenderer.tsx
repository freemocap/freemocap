import {useEffect, useMemo} from 'react';
import {Line} from '@react-three/drei';
import {BufferAttribute, BufferGeometry, CanvasTexture, Color, Matrix4, SRGBColorSpace, Vector3} from 'three';
import type {CalibrationView, CalibrationViewCamera} from '../helpers/calibration-view';
import {useViewportState} from '../scene/ViewportStateContext';

const FRUSTUM_MM = 300;
const BODY_MM = [46, 46, 60] as const;
const LABEL_ABOVE_MM = 260;

function drawing(size: number, draw: (context: OffscreenCanvasRenderingContext2D) => void): CanvasTexture {
    const canvas = new OffscreenCanvas(size, size);
    draw(canvas.getContext('2d')!);
    const texture = new CanvasTexture(canvas as unknown as HTMLCanvasElement);
    texture.colorSpace = SRGBColorSpace;
    return texture;
}

const DOT = drawing(32, context => {
    context.fillStyle = 'white';
    context.arc(16, 16, 15, 0, 2 * Math.PI);
    context.fill();
});

function Label({text}: {text: string}) {
    const texture = useMemo(() => drawing(64, context => {
        context.fillStyle = 'rgb(226 228 233)';
        context.font = '600 46px "Segoe UI", system-ui, sans-serif';
        context.textAlign = 'center';
        context.textBaseline = 'middle';
        context.fillText(text, 32, 35);
    }), [text]);
    useEffect(() => () => texture.dispose(), [texture]);
    return <sprite position={[0, -LABEL_ABOVE_MM, 0]} scale={[0.036, 0.036, 1]} renderOrder={20}>
        <spriteMaterial map={texture} sizeAttenuation={false} depthTest={false} transparent toneMapped={false}/>
    </sprite>;
}

/** Where single frames of the recording put the camera. The tighter they lie, the better its place is known. */
function PositionEstimates({positions, color}: {positions: Float32Array; color: Color}) {
    const geometry = useMemo(() => new BufferGeometry().setAttribute('position', new BufferAttribute(positions, 3)), [positions]);
    useEffect(() => () => geometry.dispose(), [geometry]);
    return <points geometry={geometry}>
        <pointsMaterial map={DOT} alphaTest={0.4} color={color} size={3.5} sizeAttenuation={false} transparent opacity={0.75} toneMapped={false}/>
    </points>;
}

function CalibrationCamera({camera}: {camera: CalibrationViewCamera}) {
    const {position, orientation: [x, y, z], halfView: [halfWidth, halfHeight]} = camera;
    const pose = useMemo(() => new Matrix4().set(
        x[0], x[1], x[2], position[0], y[0], y[1], y[2], position[1], z[0], z[1], z[2], position[2], 0, 0, 0, 1,
    ), [x, y, z, position]);
    const frustum = useMemo(() => {
        const apex = new Vector3(), corners = [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([right, down]) =>
            new Vector3(right * halfWidth, down * halfHeight, 1).multiplyScalar(FRUSTUM_MM));
        return corners.flatMap((corner, i) => [apex, corner, corner, corners[(i + 1) % 4]]);
    }, [halfWidth, halfHeight]);
    const color = useMemo(() => new Color(camera.color), [camera.color]);
    const shown = useMemo(() => camera.seesBoard ? color : color.clone().multiplyScalar(0.5), [color, camera.seesBoard]);
    return <>
        {camera.positionEstimates.length > 0 && <PositionEstimates positions={camera.positionEstimates} color={color}/>}
        <group matrix={pose} matrixAutoUpdate={false}>
            <mesh><boxGeometry args={[...BODY_MM]}/><meshBasicMaterial color={shown} toneMapped={false}/></mesh>
            <Line segments points={frustum} color={shown} lineWidth={1.5} toneMapped={false}/>
            <Label text={camera.label}/>
        </group>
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
