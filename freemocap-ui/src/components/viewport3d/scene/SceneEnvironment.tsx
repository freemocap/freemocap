import { Grid } from "@react-three/drei";
import { useViewportState } from "./ViewportStateContext";

/** Scene lighting (always on — lit materials go black without it) plus the
 *  toggleable floor grid and origin axes. The grid stands for the ground plane, so
 *  it is not drawn while there is none. */
export function SceneEnvironment({ hasGroundPlane }: { hasGroundPlane: boolean }) {
    const { visibility } = useViewportState();

    return (
        <>
            <ambientLight intensity={0.6} />
            <directionalLight position={[3e3, 3e3, 3e3]} intensity={0.5} />
            <directionalLight position={[-3e3, -2e3, -3e3]} intensity={0.3} />
            {visibility.floorGrid && hasGroundPlane && (
                <>
                    <Grid
                        renderOrder={-1}
                        position={[0, 0, -0.01]}
                        rotation={[Math.PI / 2, 0, 0]}
                        infiniteGrid
                        cellSize={1000}
                        cellThickness={0.5}
                        sectionSize={50}
                        sectionThickness={1}
                        // @ts-ignore
                        sectionColor={[0.1, 0, 0.1]}
                        fadeDistance={10000}
                    />
                    <axesHelper scale={100} />
                </>
            )}
        </>
    );
}
