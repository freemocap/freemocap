import {CameraConfig, DEFAULT_CAMERA_FRAMERATE, extractConfigSettings, HIGH_EXPOSURE} from './cameras-types';
import {IS_MAC} from '@/utils/platform';

const STORAGE_KEY = 'freemocap-camera-settings';

// Version 2 entries were written after the frame-rate control existed.
// Earlier entries could only have stored the old automatic default (-1).
const CURRENT_SETTINGS_VERSION = 2;
// On macOS OpenCV misreported every exposure as 0, which was saved and then limited to this when applied.
const MISREPORTED_EXPOSURE_REPLACEMENT = -5;

// What we persist per camera: the user-tunable settings + selection state
export interface PersistedCameraSettings {
    selected: boolean;
    realtimeEnabled: boolean;
    desiredConfig: Partial<CameraConfig>;
    settingsVersion?: number;
}

export type PersistedCameraSettingsMap = Record<string, PersistedCameraSettings>;

// Replace saved values that users could not have chosen when they were saved.
export function migratePersistedCameraSettings(settings: PersistedCameraSettingsMap, isMac = IS_MAC): PersistedCameraSettingsMap {
    const migrated: PersistedCameraSettingsMap = {};
    for (const [cameraId, entry] of Object.entries(settings)) {
        const isCurrent = (entry.settingsVersion ?? 1) >= CURRENT_SETTINGS_VERSION;
        const exposureMisreported = isMac && (entry.desiredConfig?.exposure ?? HIGH_EXPOSURE) > HIGH_EXPOSURE;
        if (isCurrent && !exposureMisreported) {
            migrated[cameraId] = entry;
            continue;
        }
        const desiredConfig = {...entry.desiredConfig};
        if (!isCurrent && (desiredConfig.framerate === undefined || desiredConfig.framerate <= 0)) {
            desiredConfig.framerate = DEFAULT_CAMERA_FRAMERATE;
        }
        if (exposureMisreported) desiredConfig.exposure = MISREPORTED_EXPOSURE_REPLACEMENT;
        migrated[cameraId] = {
            ...entry,
            desiredConfig,
            settingsVersion: CURRENT_SETTINGS_VERSION,
        };
    }
    return migrated;
}

export function loadPersistedCameraSettings(): PersistedCameraSettingsMap {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw === null) {
        return {};
    }
    try {
        const parsed: unknown = JSON.parse(raw);
        if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
            throw new Error(`Expected object in localStorage key "${STORAGE_KEY}", got ${typeof parsed}`);
        }
        return migratePersistedCameraSettings(parsed as PersistedCameraSettingsMap);
    } catch (e) {
        // Corrupted data — nuke it and start fresh
        localStorage.removeItem(STORAGE_KEY);
        throw new Error(`Failed to parse persisted camera settings, cleared storage: ${e}`);
    }
}

export function savePersistedCameraSettings(settings: PersistedCameraSettingsMap): void {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(settings));
}

export function clearPersistedCameraSettings(): void {
    localStorage.removeItem(STORAGE_KEY);
}

// Build a settings entry from a desired config + selection state
export function buildPersistedEntry(
    desiredConfig: CameraConfig,
    selected: boolean,
    realtimeEnabled: boolean,
): PersistedCameraSettings {
    return {
        selected,
        realtimeEnabled,
        desiredConfig: extractConfigSettings(desiredConfig),
        settingsVersion: CURRENT_SETTINGS_VERSION,
    };
}
