export type ResizeHandle = 'n' | 's' | 'e' | 'w' | 'ne' | 'nw' | 'se' | 'sw';

/** `bottom` is measured from the lower edge of the window up. The panel hangs on it, so it grows upwards by itself. */
export interface PanelBox {left: number; bottom: number; width: number; height: number}

const MIN_WIDTH = 240;
export const MIN_HEIGHT = 100;

export function resized(handle: ResizeHandle, start: PanelBox, dx: number, dy: number): PanelBox {
    const wider = handle.includes('e') ? dx : handle.includes('w') ? -dx : 0;
    const taller = handle.includes('s') ? Math.min(dy, start.bottom) : handle.includes('n') ? -dy : 0;
    const width = Math.max(MIN_WIDTH, start.width + wider), height = Math.max(MIN_HEIGHT, start.height + taller);
    return {
        width, height,
        left: handle.includes('w') ? start.left + start.width - width : start.left,
        bottom: handle.includes('s') ? start.bottom + start.height - height : start.bottom,
    };
}
