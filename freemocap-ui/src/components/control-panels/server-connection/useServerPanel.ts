import {serverClient} from '@/services/server/sdk';
import React, {useCallback, useEffect, useRef, useState} from 'react';
import {useServer} from '@/services/server/ServerContextProvider';
import {useTranslation} from 'react-i18next';
import {useElectronIPC} from '@/services';
import {useAppDispatch} from '@/store';
import {serverStartErrorCleared, serverStartErrorReceived} from '@/store/slices/connection/connection-slice';
import {DEFAULT_HOST, DEFAULT_PORT, serverUrls} from '@/constants/server-urls';
import {ExecutableCandidate} from './server-connection-types';
import {STORAGE_KEYS, loadFromStorage, saveToStorage} from './storage';

// Shared by all panels: collapsing the sidebar replaces the panel by another one.
let autoLaunchBlocked = false;

export interface ServerPanelState {
    // server context
    isConnected: boolean;
    isFailed: boolean;
    connectedCameraIds: string[];
    // electron
    isElectron: boolean;
    // persisted UI
    expanded: boolean;
    setExpanded: React.Dispatch<React.SetStateAction<boolean>>;
    selectedExePath: string;
    setSelectedExePath: React.Dispatch<React.SetStateAction<string>>;
    autoLaunchServer: boolean;
    autoConnectWs: boolean;
    serverHost: string;
    serverPort: number;
    // drafts
    hostDraft: string;
    setHostDraft: React.Dispatch<React.SetStateAction<string>>;
    portDraft: string;
    setPortDraft: React.Dispatch<React.SetStateAction<string>>;
    // transient
    serverRunning: boolean;
    serverLoading: boolean;
    currentExePath: string | null;
    candidates: ExecutableCandidate[];
    candidatesLoading: boolean;
    processInfo: { pid: number | undefined; killed: boolean } | null;
    error: string | null;
    shutdownNotice: string | null;
    // actions
    startServer: () => Promise<void>;
    stopServer: () => Promise<void>;
    resetServer: () => Promise<void>;
    refreshCandidates: () => Promise<void>;
    browseForExecutable: () => Promise<void>;
    // toggle handlers
    handleToggleAutoLaunch: (newState: boolean) => void;
    handleToggleAutoConnectWs: (newState: boolean) => void;
    handleToggleServerRunning: () => void;
    handleToggleWsConnected: () => void;
    // host/port
    applyHostPort: () => void;
    handleHostPortKeyDown: (e: React.KeyboardEvent) => void;
    // derived
    wsStatusColor: string;
    serverStatusColor: string;
    validCandidates: ExecutableCandidate[];
    invalidCandidates: ExecutableCandidate[];
}

export function useServerPanel(): ServerPanelState {
    const {isConnected, isFailed, connect, disconnect, connectedCameraIds, updateServerConnection} = useServer();
    const dispatch = useAppDispatch();
    const {t} = useTranslation();
    const {isElectron, api} = useElectronIPC();

    // Persisted UI state
    const [expanded, setExpanded] = useState(() => loadFromStorage(STORAGE_KEYS.PANEL_EXPANDED, false));
    const [selectedExePath, setSelectedExePath] = useState(() => loadFromStorage(STORAGE_KEYS.SELECTED_EXE_PATH, ''));
    const [autoLaunchServer, setAutoLaunchServer] = useState(() => import.meta.env.DEV ? false : loadFromStorage(STORAGE_KEYS.AUTO_LAUNCH_SERVER, true));    const [autoConnectWs, setAutoConnectWs] = useState(() => loadFromStorage(STORAGE_KEYS.AUTO_CONNECT_WS, true));
    const [serverHost, setServerHost] = useState(() => loadFromStorage(STORAGE_KEYS.SERVER_HOST, DEFAULT_HOST));
    const [serverPort, setServerPort] = useState(() => loadFromStorage(STORAGE_KEYS.SERVER_PORT, DEFAULT_PORT));

    // Text field drafts (applied on blur/enter so we don't reconnect on every keystroke)
    const [hostDraft, setHostDraft] = useState(serverHost);
    const [portDraft, setPortDraft] = useState(String(serverPort));

    // Transient state
    const [serverRunning, setServerRunning] = useState(false);
    const [serverLoading, setServerLoading] = useState(false);
    const [currentExePath, setCurrentExePath] = useState<string | null>(null);
    const [candidates, setCandidates] = useState<ExecutableCandidate[]>([]);
    const [candidatesLoading, setCandidatesLoading] = useState(false);
    const [candidatesInitialized, setCandidatesInitialized] = useState(false);
    const [processInfo, setProcessInfo] = useState<{ pid: number | undefined; killed: boolean } | null>(null);
    const [error, setError] = useState<string | null>(null);
    const [shutdownNotice, setShutdownNotice] = useState<string | null>(null);

    const autoLaunchFiredRef = useRef(false);
    const serverLaunchingRef = useRef(false);
    const serverStoppingRef = useRef(false);

    useEffect(() => {
        if (isConnected) {
            setShutdownNotice(null);
            setError(null);
        }
    }, [isConnected]);

    // ── Persistence effects ──

    useEffect(() => { saveToStorage(STORAGE_KEYS.PANEL_EXPANDED, expanded); }, [expanded]);
    useEffect(() => { saveToStorage(STORAGE_KEYS.SELECTED_EXE_PATH, selectedExePath); }, [selectedExePath]);
    useEffect(() => { saveToStorage(STORAGE_KEYS.AUTO_LAUNCH_SERVER, autoLaunchServer); }, [autoLaunchServer]);
    useEffect(() => { saveToStorage(STORAGE_KEYS.AUTO_CONNECT_WS, autoConnectWs); }, [autoConnectWs]);
    useEffect(() => { saveToStorage(STORAGE_KEYS.SERVER_HOST, serverHost); }, [serverHost]);
    useEffect(() => { saveToStorage(STORAGE_KEYS.SERVER_PORT, serverPort); }, [serverPort]);

    // Apply persisted host/port to the server connection once on mount.
    // Intentionally runs only once — serverHost/serverPort here are the values
    // loaded from localStorage at initialisation. Subsequent reconnections when
    // the user changes these values are handled by applyHostPort().
    // eslint-disable-next-line react-hooks/exhaustive-deps
    useEffect(() => {
        updateServerConnection(serverHost, serverPort);
    }, []);

    // ── Server status polling ──

    const pollServerStatus = useCallback(async () => {
        if (!isElectron || !api) return;
        try {
            const running = await api.pythonServer.isRunning.query();
            setServerRunning(running);
            const info = await api.pythonServer.getProcessInfo.query();
            setProcessInfo(info);
            const exePath = await api.pythonServer.getExecutablePath.query();
            setCurrentExePath(exePath);
        } catch (err) {
            console.error('Failed to poll server status:', err);
        }
    }, [isElectron, api]);

    // ── Candidate management ──

    const loadCandidates = useCallback(async () => {
        if (!isElectron || !api) return;
        setCandidatesLoading(true);
        try {
            const result = await api.pythonServer.getExecutableCandidates.query();
            const typed = result as ExecutableCandidate[];
            setCandidates(typed);
            // Fall back to an auto-detected candidate if there's no persisted
            // selection, or the persisted one (e.g. from a previous app version
            // with a different bundle layout) no longer validates.
            const persistedIsValid = typed.some((c) => c.path === selectedExePath && c.isValid);
            if (!selectedExePath || !persistedIsValid) {
                const firstValid = typed.find((c) => c.isValid);
                if (firstValid) setSelectedExePath(firstValid.path);
            }
        } catch (err) {
            console.error('Failed to load executable candidates:', err);
            setError(`Failed to load candidates: ${err instanceof Error ? err.message : String(err)}`);
        } finally {
            setCandidatesLoading(false);
            setCandidatesInitialized(true);
        }
    }, [isElectron, api, selectedExePath]);

    const refreshCandidates = useCallback(async () => {
        if (!isElectron || !api) return;
        setCandidatesLoading(true);
        setError(null);
        try {
            const result = await api.pythonServer.refreshCandidates.mutate();
            const typed = result as ExecutableCandidate[];
            setCandidates(typed);
            const firstValid = typed.find((c) => c.isValid);
            if (firstValid) setSelectedExePath(firstValid.path);
        } catch (err) {
            console.error('Failed to refresh candidates:', err);
            setError(`Failed to refresh: ${err instanceof Error ? err.message : String(err)}`);
        } finally {
            setCandidatesLoading(false);
        }
    }, [isElectron, api]);

    const browseForExecutable = useCallback(async () => {
        if (!isElectron || !api) return;
        try {
            const filePath = await api.fileSystem.selectExecutableFile.mutate();
            if (filePath) setSelectedExePath(filePath);
        } catch (err) {
            console.error('Failed to browse for executable:', err);
            setError(`Browse failed: ${err instanceof Error ? err.message : String(err)}`);
        }
    }, [isElectron, api]);

    // ── Server actions ──

    const startServer = useCallback(async () => {
        if (!isElectron || !api) return;
        if (serverLaunchingRef.current) return;
        serverLaunchingRef.current = true;
        setServerLoading(true);
        setError(null);
        setShutdownNotice(null);
        dispatch(serverStartErrorCleared());
        try {
            try {
                await api.pythonServer.start.mutate({ exePath: selectedExePath || null });
            } catch (err) {
                if (selectedExePath) {
                    // Stored path exists on disk but failed to actually launch (stale
                    // mount dir, wrong arch, corrupted, permissions, etc.) — clear it
                    // and let the backend auto-detect a valid candidate instead.
                    console.warn('Stored executable path failed to launch, clearing and retrying with auto-detection:', err);
                    setSelectedExePath('');
                    await api.pythonServer.start.mutate({ exePath: null });
                } else {
                    throw err;
                }
            }
            await pollServerStatus();
        } catch (err) {
            console.error('Failed to start server:', err);
            const message = `Start failed: ${err instanceof Error ? err.message : String(err)}`;
            setError(message);
            dispatch(serverStartErrorReceived(message));
        } finally {
            setServerLoading(false);
            serverLaunchingRef.current = false;
        }
    }, [isElectron, api, selectedExePath, pollServerStatus, dispatch]);

    const stopServer = useCallback(async () => {
        if (serverStoppingRef.current) return;
        serverStoppingRef.current = true;
        // Explicitly stopping must not trigger the pending automatic launcher.
        autoLaunchFiredRef.current = true;
        setServerLoading(true);
        setError(null);
        setShutdownNotice(null);
        try {
            const response = await serverClient().responses.shutdown_server_shutdown_post({cache: 'no-store', signal: AbortSignal.timeout(15000)});
            if (!response.ok) throw new Error(`HTTP ${response.status} ${response.statusText}`);
            setShutdownNotice('Shutdown requested.');
        } catch (err) {
            console.error('Failed to stop server:', err);
            setError(`Stop failed: ${err instanceof Error ? err.message : String(err)}`);
        } finally {
            setServerLoading(false);
            serverStoppingRef.current = false;
        }
    }, []);

    // For a server that no longer answers, or to change its executable.
    const relaunchServer = useCallback(async () => {
        if (!isElectron || !api) return;
        dispatch(serverStartErrorCleared());
        try {
            await api.pythonServer.stop.mutate();
            await new Promise((resolve) => setTimeout(resolve, 500));
            try {
                await api.pythonServer.start.mutate({ exePath: selectedExePath || null });
            } catch (err) {
                if (selectedExePath) {
                    console.warn('Stored executable path failed to launch, clearing and retrying with auto-detection:', err);
                    setSelectedExePath('');
                    await api.pythonServer.start.mutate({ exePath: null });
                } else {
                    throw err;
                }
            }
            await pollServerStatus();
        } catch (err) {
            console.error('Failed to reset server:', err);
            const message = `Reset failed: ${err instanceof Error ? err.message : String(err)}`;
            setError(message);
            dispatch(serverStartErrorReceived(message));
        }
    }, [isElectron, api, selectedExePath, pollServerStatus, dispatch]);

    const resetServer = useCallback(async () => {
        if (serverStoppingRef.current) return;
        serverStoppingRef.current = true;
        // No server is connected for some seconds; the automatic launcher must not start another one.
        autoLaunchBlocked = true;
        setServerLoading(true);
        setError(null);
        setShutdownNotice(null);
        const launchedByApp = serverRunning && ['localhost', '127.0.0.1'].includes(serverHost) && serverPort === DEFAULT_PORT;
        const newExecutable = Boolean(selectedExePath && currentExePath && selectedExePath !== currentExePath);
        try {
            if (launchedByApp && newExecutable) {
                await relaunchServer();
                return;
            }
            // Writing the timestamps of a long recording can keep the server from answering for a while.
            const response = await serverClient().responses.reset_server_reset_post({cache: 'no-store', signal: AbortSignal.timeout(30000)});
            if (!response.ok) throw new Error(`HTTP ${response.status} ${response.statusText}`);
            setShutdownNotice('Reset requested.');
        } catch (err) {
            console.error('Failed to reset server:', err);
            if (launchedByApp) await relaunchServer();
            else setError(`Reset failed: ${err instanceof Error ? err.message : String(err)}`);
        } finally {
            setServerLoading(false);
            serverStoppingRef.current = false;
        }
    }, [serverRunning, serverHost, serverPort, selectedExePath, currentExePath, relaunchServer]);

    // ── Initial load + polling ──

    useEffect(() => {
        if (isElectron && api) {
            pollServerStatus();
            loadCandidates();
        }
    }, [isElectron, api, pollServerStatus, loadCandidates]);

    useEffect(() => {
        if (!isElectron || !api) return;
        const interval = setInterval(pollServerStatus, 5000);
        return () => clearInterval(interval);
    }, [isElectron, api, pollServerStatus]);

    // ── Auto-launch server (once) ──

    useEffect(() => {
        if (!isElectron || !api) return;
        if (!autoLaunchServer) return;
        if (autoLaunchFiredRef.current || autoLaunchBlocked) return;
        // Wait for the initial candidate load/validation pass to actually
        // complete (not just "not currently loading") before auto-launching —
        // candidatesLoading starts false, so checking it alone races against
        // loadCandidates() setting it true on mount.
        if (!candidatesInitialized) return;
        if (candidatesLoading) return;
        if (serverRunning || isConnected || serverLoading) return;

        autoLaunchFiredRef.current = true;
        console.log('Auto-launching server...');
        startServer();
    }, [isElectron, api, autoLaunchServer, candidatesInitialized, candidatesLoading, serverRunning, isConnected, serverLoading, startServer]);

    // ── WebSocket auto-reconnect ──

    useEffect(() => {
        if (!autoConnectWs) return;
        connect();
    }, [autoConnectWs, serverHost, serverPort, connect]);

    // ── Toggle handlers ──

    const handleToggleAutoLaunch = useCallback((newState: boolean) => {
        setAutoLaunchServer(newState);
    }, []);

    const handleToggleAutoConnectWs = useCallback((newState: boolean) => {
        setAutoConnectWs(newState);
        if (!newState) disconnect();
        else connect();
    }, [connect, disconnect]);

    const handleToggleServerRunning = useCallback(() => {
        if (serverRunning) stopServer();
        else startServer();
    }, [serverRunning, startServer, stopServer]);

    const handleToggleWsConnected = useCallback(() => {
        if (isConnected) {
            setAutoConnectWs(false);
            disconnect();
        } else {
            setAutoConnectWs(true);
            connect();
        }
    }, [isConnected, connect, disconnect]);

    // ── Host / port ──

    const applyHostPort = useCallback(() => {
        const trimmedHost = hostDraft.trim();
        const parsedPort = parseInt(portDraft, 10);
        if (!trimmedHost) return;
        if (isNaN(parsedPort) || parsedPort < 1 || parsedPort > 65535) return;
        setServerHost(trimmedHost);
        setServerPort(parsedPort);
        updateServerConnection(trimmedHost, parsedPort);
    }, [hostDraft, portDraft, updateServerConnection]);

    const handleHostPortKeyDown = useCallback((e: React.KeyboardEvent) => {
        if (e.key === 'Enter') applyHostPort();
    }, [applyHostPort]);

    // ── Derived values ──

    const wsStatusColor = isConnected ? '#00ffff' : '#f44336';
    const serverStatusColor = serverRunning ? 'var(--color-success)' : 'var(--color-text-muted)';
    const validCandidates = candidates.filter((c) => c.isValid);
    const invalidCandidates = candidates.filter((c) => !c.isValid);

    return {
        isConnected,
        isFailed,
        connectedCameraIds,
        isElectron,
        expanded,
        setExpanded,
        selectedExePath,
        setSelectedExePath,
        autoLaunchServer,
        autoConnectWs,
        serverHost,
        serverPort,
        hostDraft,
        setHostDraft,
        portDraft,
        setPortDraft,
        serverRunning,
        serverLoading,
        currentExePath,
        candidates,
        candidatesLoading,
        processInfo,
        error,
        shutdownNotice,
        startServer,
        stopServer,
        resetServer,
        refreshCandidates,
        browseForExecutable,
        handleToggleAutoLaunch,
        handleToggleAutoConnectWs,
        handleToggleServerRunning,
        handleToggleWsConnected,
        applyHostPort,
        handleHostPortKeyDown,
        wsStatusColor,
        serverStatusColor,
        validCandidates,
        invalidCandidates,
    };
}
