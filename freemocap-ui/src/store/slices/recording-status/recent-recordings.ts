import type {RecordingLayoutPresetName} from '@/store/slices/active-recording/layout-presets/layout-presets';
import {detectLayoutPreset} from '@/store/slices/active-recording/recording-structure';
import type {RecordingListEntry} from './recording-status-thunks';

export interface RecentRecording {
    name: string;
    path: string;
    videoCount: number;
    durationSeconds: number | null;
    layoutPreset?: RecordingLayoutPresetName;
}

const RECENT_COUNT = 5;
const NAMED_BY_TIME = /^(\d{4})-(\d\d)-(\d\d)[T_](\d\d)[-_](\d\d)[-_]\d\d(?:_gmt[+-]\d+)?(?:_(.+))?$/i;

/** Those that were recorded or worked on last, newest first. The server gives the time their folder changed. */
export function recentRecordings(recordings: readonly RecordingListEntry[]): RecentRecording[] {
    const changed = ({created_timestamp}: RecordingListEntry) => created_timestamp ?? '';
    return [...recordings].sort((a, b) => changed(a) < changed(b) ? 1 : changed(a) > changed(b) ? -1 : 0).slice(0, RECENT_COUNT)
        .map(({name, path, video_count, duration_seconds, layout_validation}) => ({name, path, videoCount: video_count, durationSeconds: duration_seconds,
            layoutPreset: layout_validation ? detectLayoutPreset(layout_validation) : undefined}));
}

/** The name of a recording, with the time it was made in words if that is its name. */
export function recordingLabel(name: string, now: Date, locale: string): string {
    const parts = NAMED_BY_TIME.exec(name);
    if (!parts) return name;
    const [, year, month, day, hour, minute, tag] = parts;
    const date = new Date(Number(year), Number(month) - 1, Number(day));
    const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    const daysAgo = Math.round((today.getTime() - date.getTime()) / 86_400_000);
    const words = daysAgo === 0 || daysAgo === 1 ? new Intl.RelativeTimeFormat(locale, {numeric: 'auto'}).format(-daysAgo, 'day')
        : date.toLocaleDateString(locale, {month: 'short', day: 'numeric', year: date.getFullYear() === now.getFullYear() ? undefined : 'numeric'});
    return `${words.charAt(0).toLocaleUpperCase(locale)}${words.slice(1)} ${hour}:${minute}${tag ? ` ${tag}` : ''}`;
}

export function durationLabel(seconds: number | null): string {
    if (seconds === null) return '';
    const whole = Math.round(seconds), hours = Math.floor(whole / 3600), minutes = Math.floor(whole / 60) % 60;
    const padded = (value: number) => String(value).padStart(2, '0');
    return hours > 0 ? `${hours}:${padded(minutes)}:${padded(whole % 60)}` : `${minutes}:${padded(whole % 60)}`;
}
