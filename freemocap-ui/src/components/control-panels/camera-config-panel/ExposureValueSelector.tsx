import {useEffect, useRef, useState} from 'react';
import TooltipSurface from '@/components/ui-components/TooltipSurface';
import ValueSelector from '@/components/ui-components/ValueSelector';
import {EXPOSURE_MAX, EXPOSURE_MIN, HIGH_EXPOSURE} from '@/store/slices/cameras/cameras-types';

interface ExposureValueSelectorProps {
    value: number;
    onChange: (value: number) => void;
    disabled?: boolean;
}

export default function ExposureValueSelector({value, onChange, disabled}: ExposureValueSelectorProps) {
    const ref = useRef<HTMLDivElement>(null);
    const [hovered, setHovered] = useState(false);
    const shown = Math.max(EXPOSURE_MIN, Math.min(EXPOSURE_MAX, value));

    useEffect(() => {
        const element = ref.current;
        if (!element) return;
        // React's onMouseLeave is lost when the pointer leaves from a disabled button, as "+" is at the maximum.
        const enter = () => setHovered(true);
        const leave = () => setHovered(false);
        element.addEventListener('mouseenter', enter);
        element.addEventListener('mouseleave', leave);
        return () => {
            element.removeEventListener('mouseenter', enter);
            element.removeEventListener('mouseleave', leave);
        };
    }, []);

    return (
        <div ref={ref} className="pos-rel">
            <ValueSelector value={shown} min={EXPOSURE_MIN} max={EXPOSURE_MAX} step={1}
                onChange={onChange} disabled={disabled} ariaLabel="Exposure"/>
            <TooltipSurface open={hovered && shown >= HIGH_EXPOSURE} role="tooltip"
                className="tooltip-container elevated-sharp pos-bottom p-01 br-2 bg-dark">
                <div className="tooltip-inner br-1 pl-2 pr-2 pt-1 pb-1 border-1 border-mid-black border-solid"
                    style={{maxWidth: 240}}>
                    <p className="text-white text md">
                        High exposure increases motion blur. Consider using brighter lighting instead.
                    </p>
                </div>
            </TooltipSurface>
        </div>
    );
}
