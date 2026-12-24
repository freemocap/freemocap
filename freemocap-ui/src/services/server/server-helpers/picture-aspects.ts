interface Picture {cameraId: string; width: number; height: number}

/** Pictures are scaled to their tile, so their proportions vary by a pixel's rounding. That is not a new shape. */
const SAME_SHAPE = 0.03;

/** Returns the same object unless a camera's picture changed shape, for example after it was rotated. */
export function updatePictureAspects(known: Record<string, number>, pictures: readonly Picture[]): Record<string, number> {
    let updated = known;
    for (const {cameraId, width, height} of pictures) {
        if (width < 1 || height < 1) continue;
        const aspect = width / height;
        if (Math.abs(Math.log(aspect / (known[cameraId] ?? Infinity))) <= SAME_SHAPE) continue;
        updated = {...updated, [cameraId]: aspect};
    }
    return updated;
}
