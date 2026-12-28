import {useMemo} from 'react';
import {useServer} from '@/services/server/server-context';
import {useAppSelector} from '@/store/hooks';
import {selectCameras} from '@/store/slices/cameras/cameras-selectors';

/** The cameras on show, in the order of their index. */
export function useSortedCameras(): Array<{id: string; index: number | null}> {
    const {connectedCameraIds} = useServer();
    const cameras = useAppSelector(selectCameras);
    return useMemo(() => {
        const indexById = new Map(cameras.map(camera => [camera.id, camera.index]));
        return connectedCameraIds
            .map(id => ({id, index: indexById.get(id) ?? null}))
            .sort((a, b) => (a.index ?? Infinity) - (b.index ?? Infinity));
    }, [connectedCameraIds, cameras]);
}
