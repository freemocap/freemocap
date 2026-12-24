/** Recordings name their videos `<recording>.id-<random>.idx-<camera number>.mp4`. */
const cameraNumber = (filename: string): number => Number(/\.idx-(\d+)\b/.exec(filename)?.[1] ?? Infinity);

/** Orders video files by camera number. Names without one go last, by name, with 10 after 2. */
export function sortByCamera(filenames: readonly string[]): string[] {
    return [...filenames].sort((a, b) => {
        const first = cameraNumber(a), second = cameraNumber(b);
        return first === second ? a.localeCompare(b, undefined, {numeric: true}) : first < second ? -1 : 1;
    });
}
