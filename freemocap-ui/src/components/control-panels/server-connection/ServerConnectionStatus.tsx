import React from 'react';
import { useTranslation } from 'react-i18next';
import { useServerPanel } from './useServerPanel';
import DropdownButton from '@/components/ui-components/DropdownButton';
import ToggleButtonComponent from '@/components/ui-components/ToggleButtonComponent';
import ToggleComponent from '@/components/ui-components/ToggleComponent';
import SubactionHeader from '@/components/ui-components/SubactionHeader';
import NameDropdownSelector from '@/components/ui-components/NameDropdownSelector';
import IconButton from '@/components/ui-components/IconButton';
import ButtonSm from '@/components/ui-components/ButtonSm';
import { STATES } from '@/components/ui-components/states';
import { useAppSelector } from '@/store';
import { selectServerPid } from '@/store/slices/connection/connection-selectors';

export const ServerConnectionStatus: React.FC<{ compact?: boolean }> = ({ compact = false }) => {
    const { t } = useTranslation();
    const panel = useServerPanel();
    const {
        isConnected, isFailed, connectedCameraIds, isElectron,
        autoConnectWs, autoLaunchServer,
        serverRunning, serverLoading, currentExePath,
        candidates, candidatesLoading, processInfo, error, shutdownNotice,
        selectedExePath, setSelectedExePath,
        serverHost, serverPort, hostDraft, setHostDraft, portDraft, setPortDraft,
        startServer, stopServer, resetServer,
        refreshCandidates, browseForExecutable,
        handleToggleAutoLaunch, handleToggleAutoConnectWs,
        handleToggleServerRunning, handleToggleWsConnected,
        applyHostPort, handleHostPortKeyDown,
    } = panel;

    const serverPid = useAppSelector(selectServerPid);
    const serverApiUrl = `http://${serverHost}:${serverPort}/docs`;


    const wsState = isConnected ? STATES.CONNECTED : isFailed ? STATES.DISCONNECTED : autoConnectWs ? STATES.CONNECTING : STATES.DISCONNECTED;

    // Connectedness is the websocket, full stop. The server is reachable iff the
    // websocket is open. A startup launch failure is still surfaced visibly so
    // users do not see an indefinite Connecting spinner after a backend crash.
    const getOverallStatus = () => {
        if (wsState === STATES.CONNECTED) return { text: t('connected'), iconClass: 'connected-icon' };
        if (error && !serverLoading) return { text: 'Server failed', iconClass: 'warning-icon' };
        if (isFailed) return { text: 'Not connected', iconClass: 'warning-icon' };
        if (wsState === STATES.CONNECTING) return { text: t('connecting'), iconClass: 'loader-icon' };
        return { text: 'Not Connected', iconClass: 'warning-icon' };
    };

    const overallStatus = getOverallStatus();
    const cameraCountSuffix = isConnected && connectedCameraIds.length > 0
        ? ` (${connectedCameraIds.length} cam${connectedCameraIds.length !== 1 ? 's' : ''})`
        : '';

    const rowIconClass = (state: string) => {
        if (state === STATES.CONNECTED) return 'connected-icon';
        if (state === STATES.CONNECTING) return 'loader-icon';
        return 'warning-icon';
    };

    const toggleConfig = {
        connectConfig: { text: 'Connect', extraClasses: '' },
        connectingConfig: { text: 'Connecting...', extraClasses: 'loading disabled' },
        connectedConfig: { text: 'Connected', extraClasses: 'activated' },
    };

    if (compact) {
        return <IconButton icon={overallStatus.iconClass} />;
    }

    const executableOptions = [
        ...candidates.filter((c) => c.isValid).map((c) => c.path),
        ...candidates.filter((c) => !c.isValid).map((c) => c.path),
    ];

    const serverStatusColor = serverRunning ? 'bg-green' : 'stop-alert-icon';
    const wsStatusColor = isConnected ? 'bg-green' : 'stop-alert-icon';

    return (
        <DropdownButton
                        buttonProps={{
                            text: overallStatus.text + cameraCountSuffix,
                iconClass: overallStatus.iconClass,
                rightSideIcon: 'dropdown',
                textColor: 'text-gray',
                className: `connection-status-button-opener full-width${isConnected ? '' : ' connection-idle-outline'}`,
            }}
            dropdownClassName="connection-status-dropdown bg-dark"
            dropdownItems={
                <div className="connection-container flex flex-col p-1 gap-2 br-1 bg-darkgray border-mid-black">
                    <div className="group-0 connection-group flex flex-col gap-1 bg-middark br-1 p-1">
                        {/* Launching needs Electron; HTTP shutdown and reset work for any configured backend. */}
                        <div className="row-1 gap-1 p-1 br-1 flex justify-content-space-between items-center h-25">
                            <div className="text-container overflow-hidden flex flex-1 items-center gap-1">
                                <span className={`${isConnected ? 'bg-green' : serverStatusColor} br-5 icon icon-warning icon-size-20`} style={{ width: 8, height: 8, flexShrink: 0 }} />
                                <p className="text text-nowrap text-left bg">
                                    {isConnected ? t('running') : serverRunning ? 'Process running' : 'Not connected'}
                                </p>
                            </div>
                            {isElectron && !serverRunning && !isConnected && <ButtonSm
                                text="Launch server"
                                onClick={startServer}
                                disabled={serverLoading}
                                className="quaternary flex-shrink-0"
                            />}
                            <ButtonSm
                                text="Stop server"
                                onClick={stopServer}
                                disabled={serverLoading}
                                className="quaternary flex-shrink-0"
                            />
                            <ButtonSm
                                text="Reset server"
                                onClick={resetServer}
                                disabled={serverLoading}
                                className="quaternary flex-shrink-0"
                            />
                        </div>

                        {/* WebSocket row */}
                        <div className="row-2 gap-1 p-1 br-1 flex justify-content-space-between items-center h-25">
                            <div className="text-container overflow-hidden flex items-center gap-1">
                                <span className={`icon icon-size-20 ${rowIconClass(wsState)}`} />
                                <p className="text text-nowrap text-left bg">Websocket</p>
                            </div>
                            <ToggleButtonComponent
                                state={wsState}
                                {...toggleConfig}
                                textColor="text-white"
                                onConnect={() => { handleToggleAutoConnectWs(true); }}
                                onDisconnect={() => { handleToggleAutoConnectWs(false); }}
                            />
                        </div>
                    </div>

                    {error && <p role="alert" className="text sm text-warning p-2 border-1 border-warning br-1 text-wrap">{error}</p>}
                    {shutdownNotice && <p role="status" className="text sm text-gray p-2 text-wrap">{shutdownNotice}</p>}

                    {/* Detailed settings */}
                        <>
                            {/* Server Process Section (Electron only) */}
                            {isElectron && (
                                <div className="server-process-section bg-middark flex flex-col gap-1 br-1 p-2">
                                    <SubactionHeader text="App-launched server" />

                                    <ToggleComponent
                                        text={t('autoLaunch')}
                                        isToggled={autoLaunchServer}
                                        onToggle={handleToggleAutoLaunch}
                                    />

                                    {/* Status dot */}
                                    <div className="flex items-center gap-1 p-1">
                                        <div
                                            className={`${serverStatusColor} br-5 flex-shrink-0 icon icon-warning icon-size-20`}
                                            style={{ width: 8, height: 8 }}
                                        />
                                        <p className="text sm text-gray">
                                            {serverRunning ? t('running') : t('stopped')}
                                            {processInfo?.pid ? ` (PID: ${processInfo.pid})` : ''}
                                            {isConnected && serverPid != null ? ` · Server PID ${serverPid}` : ''}
                                        </p>
                                    </div>

                                    {/* Executable selector */}
                                    <div className="executable-selector-container flex flex-col gap-1 p-1">
                                        <div className="flex flex-row items-center justify-content-space-between">
                                            <p className="text md text-nowrap">{t('executable')}</p>
                                            <div className="executable-actions flex gap-1">
                                                <IconButton
                                                    icon="subfolder-icon"
                                                    onClick={browseForExecutable}
                                                    disabled={serverRunning || serverLoading}
                                                    title={t('browseForExecutable')}
                                                    className="icon-size-25"
                                                    tooltip={true}
                                                    tooltipText={t('browseForExecutable')}
                                                    tooltipPosition="pos-bottom"
                                                />
                                                <IconButton
                                                    icon="rotate-icon"
                                                    onClick={refreshCandidates}
                                                    disabled={serverRunning || candidatesLoading}
                                                    title={t('refreshCandidates')}
                                                    className={`icon-size-25${candidatesLoading ? ' loader-icon' : ''}`}
                                                    tooltip={true}
                                                    tooltipText={t('refreshCandidates')}
                                                    tooltipPosition="pos-bottom"
                                                />
                                            </div>
                                        </div>
                                        <NameDropdownSelector
                                            options={executableOptions}
                                            initialValue={selectedExePath}
                                            onChange={setSelectedExePath}
                                            className="flex flex-row"
                                        />
                                    </div>

                                    {/* Launch / Stop / Reset */}
                                    <div className="launch-section flex flex-row flex-wrap gap-2 flex-end">
                                        <ButtonSm
                                            text={t('launchServer')}
                                            onClick={startServer}
                                            disabled={serverRunning || isConnected || serverLoading}
                                            className="secondary"
                                            
                                        />
                                        <ButtonSm
                                            text={t('stopServer')}
                                            onClick={stopServer}
                                            disabled={serverLoading}
                                            className="secondary flex-1"
                                        />
                                        <ButtonSm
                                            text="Reset"
                                            onClick={resetServer}
                                            disabled={serverLoading}
                                            className="flex-1"
                                            buttonType="button sm quaternary"
                                        />
                                    </div>

                                    {currentExePath && (
                                        <p className="text sm text-gray text-nowrap overflow-hidden" title={currentExePath}>
                                            {t('runningPath', { path: currentExePath })}
                                        </p>
                                    )}

                                </div>
                            )}

                            {/* WebSocket Section */}
                            <div className="websocket-section bg-middark flex flex-col gap-1 br-1 p-2">
                                <SubactionHeader text="Websocket Connection" />

                                <ToggleComponent
                                    text={t('autoConnect')}
                                    isToggled={autoConnectWs}
                                    onToggle={handleToggleAutoConnectWs}
                                />

                                <div className="flex gap-1">
                                    <div className="input-with-string flex-3">
                                        <input
                                            className="input-field"
                                            placeholder={t('host')}
                                            value={hostDraft}
                                            onChange={(e) => setHostDraft(e.target.value)}
                                            onBlur={applyHostPort}
                                            onKeyDown={handleHostPortKeyDown}
                                            disabled={isConnected}
                                        />
                                    </div>
                                    <div className="input-with-unit">
                                        <input
                                            className="input-field numeric-input"
                                            type="number"
                                            placeholder={t('port')}
                                            value={portDraft}
                                            min={1}
                                            max={65535}
                                            onChange={(e) => setPortDraft(e.target.value)}
                                            onBlur={applyHostPort}
                                            onKeyDown={handleHostPortKeyDown}
                                            disabled={isConnected}
                                        />
                                    </div>
                                </div>
                                <div className="server-api-access flex flex-col gap-1 p-1">
                                    <span className="text sm text-gray">Server API</span>
                                    <a
                                        className="server-api-link text sm flex items-center gap-1"
                                        href={serverApiUrl}
                                        target="_blank"
                                        rel="noopener noreferrer"
                                        title="Open interactive API documentation in your browser"
                                    >
                                        <span className="server-api-url">{serverApiUrl}</span>
                                        <span className="externallink-icon icon icon-size-20 flex-shrink-0" aria-hidden="true" />
                                    </a>
                                </div>
                            </div>
                        </>
                </div>
            }
            
        />
    );
};
