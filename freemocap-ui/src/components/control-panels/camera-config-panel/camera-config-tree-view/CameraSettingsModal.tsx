import useDraggableTooltips from '@/hooks/useDraggableTooltips';
import React, {useEffect, useRef, useState} from 'react';
import ReactDOM from 'react-dom';
import {useAppDispatch, useAppSelector} from '@/store';
import {cameraDesiredConfigUpdated, configCopiedToAll} from '@/store/slices/cameras/cameras-slice';
import {camerasConnectOrUpdate} from '@/store/slices/cameras/cameras-thunks';
import {selectCameras} from '@/store/slices/cameras';
import {
    AUTOMATIC_EXPOSURE_ONLY,
    Camera,
    CameraConfig,
    createDefaultCameraConfig,
    ExposureMode,
    extractConfigSettings,
    ROTATION_DEGREE_LABELS,
    ROTATION_OPTIONS,
    RotationValue,
} from '@/store/slices/cameras/cameras-types';
import {withResolution} from '@/store/slices/cameras/capture-modes';
import {captureModeChoices, framerateLabel, resolutionLabel} from './capture-mode-choices';
import ButtonSm from '@/components/ui-components/ButtonSm';
import IconButton from '@/components/ui-components/IconButton';
import NameDropdownSelector from '@/components/ui-components/NameDropdownSelector';
import {Row} from '@/components/ui-components/Row';
import SegmentedControl from '@/components/ui-components/SegmentedControl';
import ExposureValueSelector from '../ExposureValueSelector';
interface CameraSettingsModalProps {
    camera: Camera;
    initialPos: {top: number; left: number};
    onClose: () => void;
}


export const CameraSettingsModal: React.FC<CameraSettingsModalProps> = ({camera, initialPos, onClose}) => {
    const dispatch = useAppDispatch();
    const allCameras = useAppSelector(selectCameras);
    const connected = useAppSelector(state => state.connection.cameraGroups.some(
        group => group.alive && camera.id in group.configs));
    const otherCamerasCount = allCameras.length - 1;
    const [pos, setPos] = useState(initialPos);
    useDraggableTooltips();
    const modalRef = useRef<HTMLDivElement>(null);

    useEffect(() => {
        const handleKey = (e: KeyboardEvent) => {
            if (e.key === 'Escape') onClose();
        };
        window.addEventListener('keydown', handleKey);
        return () => window.removeEventListener('keydown', handleKey);
    }, [onClose]);

    useEffect(() => {
        const handleClickOutside = (e: MouseEvent) => {
            if (modalRef.current && !modalRef.current.contains(e.target as Node)) onClose();
        };
        document.addEventListener('mousedown', handleClickOutside);
        return () => document.removeEventListener('mousedown', handleClickOutside);
    }, [onClose]);

    const handleConfigChange = (patch: Partial<CameraConfig>) => {
        dispatch(cameraDesiredConfigUpdated({cameraId: camera.id, config: patch}));
    };

    const config = camera.desiredConfig;
    const isManual = config.exposure_mode === 'MANUAL';
    const automaticExposureOnly = camera.deviceInfo.manualExposure === false;
    const supportedModes = camera.deviceInfo.supportedModes ?? [];
    const choices = captureModeChoices(config, supportedModes);

    return ReactDOM.createPortal(
        <div
            ref={modalRef}
            className="camera-settings-container draggable fit-content reveal slide-down camera-settings-modal modal border-1 border-black elevated-sharp flex flex-col p-1 bg-dark br-2 fadeIn gap-1 z-2"
            // style={{position: 'fixed', top: pos.top, left: pos.left, zIndex: 300}}
            onClick={e => e.stopPropagation()}
        >
            <div className="fit-content flex flex-col right-0 p-2 gap-1 bg-middark br-1 z-1">
                {/* Header */}
                <div className="subaction-header-container justify-content-space-between gap-1 br-1 flex items-center h-25 p-1">
                    <p className="text-nowrap text-left bg-md text-darkgray">Camera settings</p>
                    <div className="flex flex-row gap-1">
                        <ButtonSm
                            text={
                                otherCamerasCount > 0
                                    ? `Copy to ${otherCamerasCount} other${otherCamerasCount > 1 ? 's' : ''}`
                                    : 'No other cameras'
                            }
                            iconClass="copyover-icon"
                            buttonType={otherCamerasCount === 0 ? 'disabled' : ''}
                            onClick={() => {
                                if (otherCamerasCount > 0) dispatch(configCopiedToAll(camera.id));
                            }}
                        />
                    </div>
                </div>

                {/* Rotate */}
                <Row label="Rotate">
                    <SegmentedControl
                        options={ROTATION_OPTIONS.map((o: RotationValue) => ({
                            label: ROTATION_DEGREE_LABELS[o],
                            value: String(o),
                        }))}
                        value={String(config.rotation ?? -1)}
                        onChange={v => handleConfigChange({rotation: Number(v) as RotationValue})}
                        size="sm"
                        className="segmented-control-sm bg-darkgray"
                    />
                </Row>

                {/* Resolution: the camera's reported modes, or presets when it reports none */}
                <Row label="Resolution">
                    <NameDropdownSelector
                        options={choices.resolutions.map(choice => choice.label)}
                        initialValue={resolutionLabel(config.resolution)}
                        onChange={label => {
                            const choice = choices.resolutions.find(option => option.label === label);
                            if (choice) handleConfigChange(withResolution(config, supportedModes, choice.width, choice.height));
                        }}
                    />
                </Row>

                {/* Frame rate: the rates the camera reports at the chosen resolution */}
                {choices.framerates && (
                    <Row label="Frame rate">
                        <NameDropdownSelector
                            // Remount to show a rate replaced by a resolution change or a copy.
                            key={`framerate-${config.framerate}`}
                            options={choices.framerates.map(choice => choice.label)}
                            initialValue={framerateLabel(config.framerate)}
                            onChange={label => {
                                const choice = choices.framerates?.find(option => option.label === label);
                                if (choice) handleConfigChange({framerate: choice.framerate});
                            }}
                        />
                    </Row>
                )}

                {/* Exposure mode */}
                <Row label="Exposure">
                    <NameDropdownSelector
                        // Remount to show a mode the camera changed or did not accept.
                        key={config.exposure_mode}
                        options={['Manual', 'Auto', 'Recommend']}
                        disabledOptions={automaticExposureOnly ? ['Manual', 'Recommend'] : []}
                        disabledReason={AUTOMATIC_EXPOSURE_ONLY}
                        initialValue={
                            config.exposure_mode === 'MANUAL' ? 'Manual' :
                            config.exposure_mode === 'AUTO' ? 'Auto' : 'Recommend'
                        }
                        onChange={v => {
                            const modeMap: Record<string, ExposureMode> = {
                                Manual: 'MANUAL',
                                Auto: 'AUTO',
                                Recommend: 'RECOMMEND',
                            };
                            handleConfigChange({exposure_mode: modeMap[v]});
                        }}
                    />
                </Row>

                {automaticExposureOnly && <p className="text sm text-gray p-1">{AUTOMATIC_EXPOSURE_ONLY}</p>}

                {/* Exposure value — only when manual */}
                {isManual && !automaticExposureOnly && (
                    <Row label="Change exposure" indent>
                        <ExposureValueSelector
                            value={config.exposure ?? -7}
                            onChange={v => handleConfigChange({exposure: v})}
                        />
                    </Row>
                )}

                {/* Footer */}
                <div className="flex flex-row gap-1 pt-1">
                    <button
                        className="button sm br-1 flex-1"
                        style={{background: 'var(--color-text-primary)', color: 'var(--color-bg-primary)'}}
                        onClick={() => dispatch(camerasConnectOrUpdate())}
                        disabled={!connected}
                        title="Update camera settings"
                    >
                        <p className="text md" style={{color: 'var(--color-bg-primary)'}}>Update Settings</p>
                    </button>
                    <IconButton
                        icon="rotate-icon"
                        className="icon-size-25 gap-1 sm fit-content flex-inline text-left items-center"
                        onClick={() => handleConfigChange(extractConfigSettings(
                            createDefaultCameraConfig(camera.id, camera.index, camera.name)))}
                        ariaLabel="Reset this camera to default settings"
                        tooltip
                        tooltipText="Reset this camera to default settings"
                        tooltipPosition="pos-top"
                    />
                </div>
            </div>
        </div>,
        document.body,
    );
};


