import {useEffect, type RefObject} from 'react';
import {useAppDispatch, useAppSelector} from '@/store/hooks';
import {editCameras, rotateCameras, stepExposure, toggleRealtime} from '@/store/slices/cameras/camera-edits';
import type {CameraGroup} from '@/store/slices/cameras/camera-group';
import {recommendExposure} from '@/store/slices/cameras/cameras-thunks';
import {camerasPicked} from '@/store/slices/camera-panel';

/** The lists of the panel leave the keys to the cameras, because a list that was used keeps the focus. */
const TYPING = 'input:not([type="checkbox"]), textarea, select:not(.camera-panel select), [contenteditable="true"], [role="dialog"]';
/** Not every dialog of the app says that it is one. */
const DIALOG = '[aria-modal="true"], .splash-overlay, .bg-surface-overlay';

/** The same number again picks none. With Shift a number adds a camera or takes it away. */
export function pickedAfter(pickedIds: string[], id: string, isAdding: boolean): string[] {
    if (isAdding) return pickedIds.includes(id) ? pickedIds.filter(picked => picked !== id) : [...pickedIds, id];
    return pickedIds.length === 1 && pickedIds[0] === id ? [] : [id];
}

/** While the cameras are out of sight, the keys are for all of them. */
export function useCameraKeys({members, isLocked}: CameraGroup, panel: RefObject<HTMLElement | null>): void {
    const dispatch = useAppDispatch();
    const pickedIds = useAppSelector(state => state.cameraPanel.pickedIds);
    const isOpen = useAppSelector(state => state.cameraPanel.view.groupOpen);
    useEffect(() => {
        const picked = members.filter(({id}) => pickedIds.includes(id));
        const targets = picked.length > 0 ? picked : members;
        const actions: Record<string, (isShifted: boolean) => unknown> = {
            '-': () => dispatch(stepExposure(targets, -1)),
            '+': () => dispatch(stepExposure(targets, 1)),
            '=': () => dispatch(stepExposure(targets, 1)),
            a: () => dispatch(editCameras(targets, {exposure_mode: 'AUTO'})),
            m: () => dispatch(editCameras(targets, {exposure_mode: 'MANUAL'})),
            r: () => dispatch(recommendExposure(targets.map(({id}) => id))),
            t: isShifted => dispatch(rotateCameras(targets, isShifted ? -1 : 1)),
            l: () => dispatch(toggleRealtime(targets)),
        };
        const press = (event: KeyboardEvent) => {
            const isElsewhere = event.target instanceof Element && event.target.closest(TYPING) !== null
                || document.querySelector(DIALOG) !== null || panel.current?.offsetParent === null;
            if (members.length === 0 || event.ctrlKey || event.metaKey || event.altKey || isElsewhere) return;
            // With Shift, a number key gives another character on most keyboards.
            const digit = /^Digit(\d)$/.exec(event.code)?.[1] ?? /^\d$/.exec(event.key)?.[0];
            const camera = isOpen && digit !== undefined ? members.find(({index}) => index === Number(digit)) : undefined;
            const key = event.key.toLowerCase(), action = actions[key];
            if (event.key === 'Escape') dispatch(camerasPicked([]));
            else if (camera) dispatch(camerasPicked(pickedAfter(picked.map(({id}) => id), camera.id, event.shiftKey)));
            // Like the bolts, this one also works while nothing can be set.
            else if (action && (!isLocked || key === 'l')) action(event.shiftKey);
            // In a list, 9 would pick 90° when there is no camera 9.
            else if (digit === undefined) return;
            if (event.key !== 'Escape') event.preventDefault();
        };
        window.addEventListener('keydown', press);
        return () => window.removeEventListener('keydown', press);
    }, [dispatch, members, isLocked, pickedIds, isOpen, panel]);
}
