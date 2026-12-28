import type {ButtonHTMLAttributes, CSSProperties} from 'react';
import clsx from 'clsx';
import {cameraColor, cameraInk} from '@/components/camera-views/camera-colors';
import {useAppDispatch, useAppSelector} from '@/store/hooks';
import {cameraPanelToggled, type CameraPanelView} from '@/store/slices/camera-panel';

export const count = (amount: number, what: string): string => `${amount} ${what}${amount === 1 ? '' : 's'}`;

export function Fact({text, hint, icon}: {text: string; hint: string; icon?: string}) {
    return <span className="camera-pill" title={hint}>{icon && <i className={`icon ${icon}`}/>}{text}</span>;
}

export function CameraTag({index}: {index: number}) {
    return <span className="camera-tag" style={{'--color': cameraColor(index), '--ink': cameraInk(index)} as CSSProperties}>{index}</span>;
}

export function SectionTitle({part, children}: {part: 'groupOpen' | 'availableOpen'; children: string}) {
    const dispatch = useAppDispatch();
    const isOpen = useAppSelector(state => state.cameraPanel.view[part]);
    return <h4><button type="button" className="camera-section-title" aria-expanded={isOpen} title={isOpen ? 'Collapse' : 'Expand'}
        onClick={() => dispatch(cameraPanelToggled(part))}>
        <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden><path d="M3 1.5L6.5 5L3 8.5"/></svg>{children}
    </button></h4>;
}

export function ViewSwitch({part, label, hint}: {part: keyof CameraPanelView; label: string; hint: string}) {
    const dispatch = useAppDispatch();
    const isOn = useAppSelector(state => state.cameraPanel.view[part]);
    return <button type="button" role="switch" className="camera-view-switch" aria-checked={isOn} title={hint}
        onClick={() => dispatch(cameraPanelToggled(part))}>{label}<i/></button>;
}

export function IconAction({icon, label, title = label, className, ...button}:
    {icon: string; label: string} & ButtonHTMLAttributes<HTMLButtonElement>) {
    return <button type="button" className={clsx('camera-icon-action', className)} aria-label={label} title={title} {...button}>
        <i className={`icon ${icon}`}/>
    </button>;
}
