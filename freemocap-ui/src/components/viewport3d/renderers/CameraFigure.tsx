import {useMemo} from 'react';
import {Line} from '@react-three/drei';
import {type Color, Vector3} from 'three';
import {cameraPose, frustumCorners, type PlacedCamera} from '../helpers/calibration-view';

const BODY_MM = [20, 20, 12] as const;

/** A camera where it stands, with what it sees, in the color of the frame around its image. */
export function CameraFigure({camera, color}: {camera: PlacedCamera; color: string | Color}) {
    const [halfWidth, halfHeight] = camera.halfView;
    const pose = useMemo(() => cameraPose(camera), [camera]);
    const frustum = useMemo(() => {
        const apex = new Vector3(), corners = frustumCorners([halfWidth, halfHeight]);
        return corners.flatMap((corner, i) => [apex, corner, corner, corners[(i + 1) % 4]]);
    }, [halfWidth, halfHeight]);
    return <group matrix={pose} matrixAutoUpdate={false}>
        <mesh><boxGeometry args={[...BODY_MM]}/><meshBasicMaterial color={color} toneMapped={false}/></mesh>
        <Line segments points={frustum} color={color} lineWidth={1.5} toneMapped={false}/>
    </group>;
}
