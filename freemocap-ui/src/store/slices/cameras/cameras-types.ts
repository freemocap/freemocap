// cameras-types.ts
import {z} from 'zod';

// ==================== Constants ====================
export const PIXEL_FORMATS = ['RGB', 'BGR', 'GRAY'] as const;
export const EXPOSURE_MODES = ['MANUAL', 'AUTO', 'RECOMMEND'] as const;
export const CONNECTION_STATUS = ['disconnected', 'connecting', 'connected', 'error'] as const;


export const ROTATION_DEGREE_LABELS: Record<RotationValue, string> = {
    [-1]: '0°',
    [0]: '90°',
    [1]: '180°',
    [2]: '270°',
};

export const ROTATION_OPTIONS = [-1, 0, 1, 2] as const;
export const FOURCC_OPTIONS = ['MJPG', 'X264', 'YUYV', 'H264'] as const;

export type PixelFormat = typeof PIXEL_FORMATS[number];
export type ExposureMode = typeof EXPOSURE_MODES[number];
export type ConnectionStatus = typeof CONNECTION_STATUS[number];
export type RotationValue = typeof ROTATION_OPTIONS[number];
export type FourccOption = typeof FOURCC_OPTIONS[number];

// Helper to get rotation label for UI
export const ROTATION_LABELS: Record<RotationValue, string> = {
    [-1]: 'No Rotation',
    [0]: '90°',
    [1]: '180°',
    [2]: '270°',
};

// ==================== Camera Configuration ====================
export const CameraConfigSchema = z.object({
    // Identity
    camera_id: z.string(),
    camera_index: z.number(),
    camera_name: z.string(),
    use_this_camera: z.boolean(),

    // Video settings
    resolution: z.object({
        width: z.number().int(),
        height: z.number().int()
    }),
    framerate: z.number().min(-1).max(1000), // -1 for auto

    // Image settings
    color_channels: z.number().int().min(1).max(4),
    pixel_format: z.enum(PIXEL_FORMATS),
    rotation: z.union([z.literal(-1), z.literal(0), z.literal(1), z.literal(2)]),

    // Exposure settings
    exposure_mode: z.enum(EXPOSURE_MODES),
    exposure: z.number(),

    // Codec settings
    capture_fourcc: z.enum(FOURCC_OPTIONS),
    writer_fourcc: z.enum(FOURCC_OPTIONS),
});

export type CameraConfig = z.infer<typeof CameraConfigSchema>;

/** Settings that running cameras take over. For any other one the server closes the group and opens a new one. */
export const LIVE_SETTINGS = ['framerate', 'rotation', 'exposure_mode', 'exposure'] as const satisfies readonly (keyof CameraConfig)[];

// ==================== Camera State ====================
// One MJPEG capture resolution and every frame rate the camera reports for it,
// as listed by SkellyCam camera detection (largest resolution first).
export interface CaptureMode {
    width: number;
    height: number;
    framerates: number[];
}

export interface Camera {
    id: string;                    // Primary key (same as camera_id in config) - must be unique
    index: number;                 // Device index, e.g. the port number used in cv2.VideoCapture() - must be unique
    name: string;                  // Human-readable name, e.g. "Logitech C920" - not necessarily unique
    actualConfig: CameraConfig;     // Configuration extracted from camera stream
    desiredConfig: CameraConfig;    // User's desired configuration
    hasConfigMismatch: boolean;     // Whether actual differs from desired
    connectionStatus: 'available' | 'connected' | 'error';  // Connection state
    selected: boolean;              // UI selection state
    realtimeEnabled: boolean;       // Whether to include in realtime pipeline

    // Device info (from detection)
    deviceInfo: {
        virtual?: boolean;
        vendorId?: string;
        productId?: string;
        supportedModes?: CaptureMode[];  // Empty or absent when detection reported no modes
        usbVersion?: string | null;  // 'USB 3', 'USB 2' or 'USB 1' as the system reports it; null when unknown
    };

    // Performance metrics (optional, updated from websocket)
    metrics?: {
        fps: number;
        droppedFrames: number;
        lastFrameTime: number;
    };
}

// ==================== Store State ====================
export type CameraBackend = 'python' | 'rust';
export type CameraEdits = Record<string, Partial<CameraConfig>>;

export interface CamerasState {
    backend: CameraBackend;
    cameras: Camera[];
    isPaused: boolean;
    isLoading: boolean;
    /** The chosen cameras are being opened. Looking for cameras is only loading. */
    isConnecting: boolean;
    isClosing: boolean;
    autoApply: boolean;
    filterVirtualCameras: boolean;
    /** ID of the group that the connected cameras are in. */
    groupId: string | null;
    /** Settings of running cameras that were changed here and not sent yet, by camera ID. */
    unsentEdits: CameraEdits;
    /** The ones on their way to the server. Until it answers they count, and not what it reports. */
    sentEdits: CameraEdits;
    /** The cameras of the group that the server is replacing. It reports no group until the new one runs. */
    restarting: string[];
    /** The cameras that the server is choosing an exposure for. */
    recommending: string[];
    error: string | null;
}

// ==================== API Types ====================
export interface DetectCamerasRequest {
    filterVirtual?: boolean;
}

export interface DetectCamerasResponse {
    cameras: Array<{
        camera_id: string;
        index: number;
        name: string;
        vendor_id?: string;
        product_id?: string;
        supported_modes?: CaptureMode[];
        usb_version?: string | null;
    }>;
}

export interface CamerasConnectOrUpdateRequest {
    backend: CameraBackend;
    camera_configs: Record<string, CameraConfig>;
}

export interface ConnectCamerasResponse {
    group_id: string;
    camera_configs: Record<string, CameraConfig>;
}

// ==================== Helper Functions ====================
/** Width divided by height of the images as they arrive, turned the way the settings say. */
export function imageAspect({resolution: {width, height}, rotation}: CameraConfig): number {
    return rotation === 0 || rotation === 2 ? height / width : width / height;
}

// Request an explicit rate. A camera's own default (framerate -1) can be its
// maximum: 200 fps for some global-shutter USB cameras, which reserves enough
// USB bandwidth that several such cameras cannot stream on one controller.
export const DEFAULT_CAMERA_FRAMERATE = 30;

// The exposures of OpenCV: 2 to the power of this many seconds, so each step up is twice as bright.
export const EXPOSURE_MIN = -13;
export const EXPOSURE_MAX = -5;

export function createDefaultCameraConfig(
    id: string,
    index: number,
    name: string,
): CameraConfig {
    return {
        camera_id: id,
        camera_index: index,
        camera_name: name,
        use_this_camera: true,
        resolution: { width: 1280, height: 720 },
        framerate: DEFAULT_CAMERA_FRAMERATE,
        color_channels: 3,
        pixel_format: 'RGB',
        rotation: -1,
        exposure_mode: 'MANUAL',
        exposure: -7,
        capture_fourcc: 'MJPG',
        writer_fourcc: 'X264',
    };
}

export function areConfigsEqual(
    config1: CameraConfig,
    config2: CameraConfig
): boolean {
    return (
        config1.resolution.width === config2.resolution.width &&
        config1.resolution.height === config2.resolution.height &&
        config1.framerate === config2.framerate &&
        config1.exposure_mode === config2.exposure_mode &&
        config1.exposure === config2.exposure &&
        config1.rotation === config2.rotation &&
        config1.pixel_format === config2.pixel_format &&
        config1.capture_fourcc === config2.capture_fourcc &&
        config1.writer_fourcc === config2.writer_fourcc
    );
}

export function extractConfigSettings(
    config: CameraConfig
): Partial<CameraConfig> {
    // Extract copyable settings (exclude identity fields)
    return {
        resolution: { ...config.resolution },
        framerate: config.framerate,
        color_channels: config.color_channels,
        pixel_format: config.pixel_format,
        rotation: config.rotation,
        exposure_mode: config.exposure_mode,
        exposure: config.exposure,
        capture_fourcc: config.capture_fourcc,
        writer_fourcc: config.writer_fourcc,
    };
}

// Reconcile a fresh detection result against the cameras already in the store.
//
// A camera's `camera_id` is stable across replugs (it is a hash of the device
// path), but its `camera_index` (the OS enumeration slot) is volatile — plugging
// or unplugging a device can renumber the others. So for a camera we already
// know, we keep the user's tuned settings but always take `camera_index` from the
// fresh detection. This mirrors what the persistence layer does: `extractConfigSettings`
// deliberately omits `camera_index` because it is detection-owned, never a saved
// setting. Trusting a cached index here is what lets two cameras claim the same
// index and get rejected by the backend's uniqueness check.
export function reconcileDetectedCameras(
    previousCameras: Camera[],
    detectedCameras: Camera[],
): Camera[] {
    return detectedCameras.map(camera => {
        const existing = previousCameras.find(cam => cam.id === camera.id);
        if (!existing) return camera;
        return {
            ...camera,
            actualConfig: existing.actualConfig,
            desiredConfig: {
                ...existing.desiredConfig,
                camera_index: camera.index,
            },
            hasConfigMismatch: existing.hasConfigMismatch,
            connectionStatus: existing.connectionStatus,
            selected: existing.selected,
            realtimeEnabled: existing.realtimeEnabled,
            metrics: existing.metrics,
        };
    });
}
