import {useSyncExternalStore} from 'react';
import {useServer} from '@/services/server/server-context';

/** More than this is worth a mark: a lamp in the image is normal. */
const MARKED_SHARE = 0.02;

export function LightHistogram({cameraId}: {cameraId: string}) {
    const {imageLight} = useServer();
    const light = useSyncExternalStore(imageLight.subscribe, () => imageLight.get(cameraId));
    if (!light) return <span className="light-histogram"/>;
    const bins = [...light.bins];
    // The first and the last bin may hold most of the image. The others set the scale, so that they stay readable.
    const scale = Math.max(1, ...bins.slice(1, -1));
    const top = (amount: number) => 100 - Math.round(Math.min(1, Math.sqrt(amount / scale)) * 96);
    return <span className="light-histogram" title={`Brightness of the image: ${light.mean.toFixed(0)} of 255 on average, ${(light.overexposed * 100).toFixed(0)}% overexposed`}>
        <svg viewBox={`0 0 ${bins.length} 100`} preserveAspectRatio="none" aria-hidden>
            <path d={`M0 100${bins.map((amount, i) => `V${top(amount)}H${i + 1}`).join('')}V100Z`}/>
            {light.overexposed > MARKED_SHARE && <rect x={bins.length - 3} width="3" height="100"/>}
        </svg>
    </span>;
}
