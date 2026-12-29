import * as React from 'react';
import { HashRouter } from 'react-router-dom';
import { BasePanelLayout } from "@/layout/BasePanelLayout";
import { useAppDispatch, useAppSelector } from "@/store";
import { BaseContentRouter } from "@/layout/content/BaseContentRouter";
import { UpdateBanner } from "@/components/ui-components/UpdateBanner";
import PipelineProgressSnackbar from "@/components/pipeline-progress/PipelineProgressSnackbar";
import { AutoUpdateProvider } from "@/hooks/AutoUpdateContext";
import { PlaybackProvider } from "@/components/playback/PlaybackContext";
import { useTranslation } from "react-i18next";
import { getLocaleDirection } from "@/i18n";
import { selectRecordingsFetchedAt } from "@/store/slices/recording-status/recording-status-slice";
import { fetchAllRecordings } from "@/store/slices/recording-status/recording-status-thunks";
import { SplashScreen } from "@/components/splash/SplashScreen";
import { splashShowsOnLaunch } from "@/components/splash/splash-preference";
import { SettingsModal } from "@/components/ui-components/SettingsModal";
import { TutorialProvider, TourController } from "@/components/tutorial";

// Reloading the window is not another launch.
const SPLASH_SESSION_KEY = 'freemocap.welcomeShown';

export const AppContent = function () {
    const { i18n } = useTranslation();
    const dispatch = useAppDispatch();
    const direction = getLocaleDirection(i18n.language);
    const isServerConnected = useAppSelector(state => state.connection.isConnected);
    const hasListedRecordings = useAppSelector(selectRecordingsFetchedAt) !== null;
    const [splashOpen, setSplashOpen] = React.useState(() => sessionStorage.getItem(SPLASH_SESSION_KEY) === null && splashShowsOnLaunch());
    React.useEffect(() => {sessionStorage.setItem(SPLASH_SESSION_KEY, 'true');}, []);
    const openSplash = React.useCallback(() => setSplashOpen(true), []);
    const closeSplash = React.useCallback(() => setSplashOpen(false), []);
    const [settingsOpen, setSettingsOpen] = React.useState(false);

    // The native menu fires these events (see useMenuActions).
    React.useEffect(() => {
        const openSettings = () => setSettingsOpen(true);
        window.addEventListener('open-settings', openSettings);
        window.addEventListener('open-splash', openSplash);
        window.addEventListener('close-splash', closeSplash);
        return () => {
            window.removeEventListener('open-settings', openSettings);
            window.removeEventListener('open-splash', openSplash);
            window.removeEventListener('close-splash', closeSplash);
        };
    }, [openSplash, closeSplash]);

    React.useEffect(() => {
        document.documentElement.dir = direction;
        document.documentElement.lang = i18n.language;
    }, [direction, i18n.language]);

    // The installed app starts the server itself, which then is not there yet. Only once: listing them keeps it busy for seconds.
    React.useEffect(() => {
        if (isServerConnected && !hasListedRecordings) dispatch(fetchAllRecordings());
    }, [dispatch, isServerConnected, hasListedRecordings]);

    return (
        <HashRouter future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
            <AutoUpdateProvider>
                <TutorialProvider>
                    <PlaybackProvider>
                        <BasePanelLayout onOpenSplash={openSplash}>
                            <BaseContentRouter />
                        </BasePanelLayout>
                        <SplashScreen open={splashOpen} onClose={closeSplash} />
                        <SettingsModal open={settingsOpen} onClose={() => setSettingsOpen(false)} />
                        <TourController />
                    </PlaybackProvider>
                </TutorialProvider>
                <UpdateBanner />
                <PipelineProgressSnackbar />
            </AutoUpdateProvider>
        </HashRouter>
    );
}
