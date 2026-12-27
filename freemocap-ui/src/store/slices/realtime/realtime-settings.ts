import {pipelineChoice} from '@/types/pipeline-selection';
import type {CameraNodeConfig, RealtimePipelineConfig} from './realtime-types';

/** Keep application settings separate from Tracker's server-generated recipes.
 * Resolved responses contain both, but a subsequent Apply can select a different
 * detector, board or confidence. Tracker must resolve that recipe from the new
 * settings; replaying the previous recipe either conflicts or uses an old schema.
 */
export function realtimePipelineSettings(config: RealtimePipelineConfig): RealtimePipelineConfig {
    const cameraSettings: CameraNodeConfig & {
        skeleton_tracker_config?: unknown;
        charuco_tracker_config?: unknown;
    } = {...config.camera_node_config};
    delete cameraSettings.skeleton_tracker_config;
    delete cameraSettings.charuco_tracker_config;
    if (cameraSettings.tracking_pipeline) cameraSettings.tracking_pipeline = pipelineChoice(cameraSettings.tracking_pipeline);
    return {...config, camera_node_config: cameraSettings};
}

/** DLC uses the existing triangulation controls, independently of model fitting. */
export function realtimeExecutionSettings(config: RealtimePipelineConfig, dlcProvider: 'cpu' | 'cuda'): RealtimePipelineConfig {
    const settings = realtimePipelineSettings(config);
    if (settings.camera_node_config.detector_type !== 'dlc') return settings;
    return {
        ...settings,
        camera_node_config: {...settings.camera_node_config, charuco_tracking_enabled: false},
        skeleton_inference_node_config: {...settings.skeleton_inference_node_config, execution_provider: dlcProvider},
        aggregator_config: {...settings.aggregator_config, skeleton_fitting_enabled: !!settings.camera_node_config.dlc_geometry_path && settings.aggregator_config.triangulation_enabled,
            center_of_mass_enabled: false},
    };
}

/** Server execution overrides must not erase the user's human-tracking preferences. */
export function acceptedRealtimeSettings(resolved: RealtimePipelineConfig, requested: RealtimePipelineConfig): RealtimePipelineConfig {
    const settings = realtimePipelineSettings(resolved);
    return requested.camera_node_config.detector_type === 'dlc' ? {
        ...settings,
        camera_node_config: {...settings.camera_node_config, charuco_tracking_enabled: requested.camera_node_config.charuco_tracking_enabled},
        aggregator_config: requested.aggregator_config,
        skeleton_inference_node_config: requested.skeleton_inference_node_config,
    } : settings;
}
