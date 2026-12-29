import {useEffect, useLayoutEffect, useRef, useState, type ReactNode} from 'react';
import clsx from 'clsx';
import {useTranslation} from 'react-i18next';
import {useNavigate} from 'react-router-dom';
import ImportVideosModal from '@/components/control-panels/mocap-control-panel/ImportVideosModal';
import {LanguageSwitcher} from '@/components/languages/LanguageSwitcher';
import {useTutorial} from '@/components/tutorial';
import Checkbox from '@/components/ui-components/Checkbox';
import {EXTERNAL_URLS} from '@/constants/external-urls';
import {useAppVersion} from '@/hooks/useAppVersion';
import {useAutoUpdate} from '@/hooks/useAutoUpdate';
import {useElectronIPC} from '@/services';
import {useAppDispatch, useAppSelector} from '@/store/hooks';
import {chooseRecording, recordingOpened} from '@/store/slices/active-recording/open-recording';
import {selectHasConnectedCameras} from '@/store/slices/cameras/cameras-selectors';
import {connectChosenCameras} from '@/store/slices/realtime';
import {selectIsAnyRecording} from '@/store/slices/recording/recording-slice';
import {durationLabel, recordingLabel, type RecentRecording} from '@/store/slices/recording-status/recent-recordings';
import {fetchAllRecordings} from '@/store/slices/recording-status/recording-status-thunks';
import {setSplashShowsOnLaunch, splashShowsOnLaunch} from './splash-preference';
import './splash.css';

const openInBrowser = (url: string) => { window.open(url, '_blank'); };

function Entry({icon, children, isMain = false, ...button}: {icon: string; children: ReactNode; isMain?: boolean; onClick: () => void; title?: string; disabled?: boolean; 'aria-busy'?: boolean}) {
    return <button type="button" className={clsx('splash-entry', isMain && 'is-main')} {...button}><i className={`icon ${icon}`}/>{children}</button>;
}

function Version() {
    const {t} = useTranslation();
    const version = useAppVersion();
    const {status, isLatest, errorMessage, checkForUpdate} = useAutoUpdate();
    if (!version) return null;
    const isOld = isLatest === false;
    return <>
        <p>v{version}</p>
        <button type="button" className={clsx(isOld && 'is-update')} title={status === 'error' ? errorMessage ?? undefined : undefined}
            onClick={isOld ? () => openInBrowser(EXTERNAL_URLS.DOWNLOADS) : checkForUpdate}>
            {isOld ? t('updateAvailable') : status === 'checking' ? t('splash.checking') : status === 'error' ? t('updateError') : t(isLatest ? 'splash.upToDate' : 'checkForUpdates')}
        </button>
    </>;
}

function Recent({recordings, onOpen, onOpenAll}: {recordings: readonly RecentRecording[]; onOpen: (recording: RecentRecording) => void; onOpenAll: () => void}) {
    const {t, i18n} = useTranslation();
    return <section aria-label={t('splash.recent')}>
        <h2>{t('splash.recent')}</h2>
        {recordings.map(recording => <Entry key={recording.path} icon="recordingfile-icon" title={recording.path} onClick={() => onOpen(recording)}>
            <span>{recordingLabel(recording.name, new Date(), i18n.language)}</span>
            <small>{t('splash.cameras', {count: recording.videoCount})}</small> <small>{durationLabel(recording.durationSeconds)}</small>
        </Entry>)}
        <Entry icon="empty-icon" onClick={onOpenAll}>{t('splash.allRecordings')}</Entry>
    </section>;
}

/** In place of the recordings as long as there are none. Later, both of these are in the settings. */
function QuickSetup() {
    const {t} = useTranslation();
    const {api} = useElectronIPC();
    const [sendsPings, setSendsPings] = useState<boolean | null>(null);
    useEffect(() => {
        api?.telemetry.getEnabled.query().then(setSendsPings, error => console.error('Failed to load telemetry preference:', error));
    }, [api]);
    const choose = (enabled: boolean) => {
        setSendsPings(enabled);
        api?.telemetry.setEnabled.mutate({enabled}).catch(error => console.error('Failed to save telemetry preference:', error));
    };
    return <section aria-label={t('splash.quickSetup')}>
        <h2>{t('splash.quickSetup')}</h2>
        <div className="splash-setting"><span>{t('language')}</span><LanguageSwitcher/></div>
        {sendsPings !== null && <label className="splash-setting checkbox"><span>{t('splash.usagePings')}</span>
            <input type="checkbox" checked={sendsPings} onChange={event => choose(event.target.checked)}/></label>}
    </section>;
}

function Splash({onClose, onImport}: {onClose: () => void; onImport: () => void}) {
    const {t} = useTranslation();
    const dispatch = useAppDispatch(), navigate = useNavigate(), {startTour} = useTutorial(), {isElectron} = useElectronIPC();
    const isServerThere = useAppSelector(state => state.connection.isConnected);
    const startError = useAppSelector(state => state.connection.serverStartError), startErrorBefore = useRef(startError);
    const isRecording = useAppSelector(selectIsAnyRecording);
    const hasCameras = useAppSelector(selectHasConnectedCameras), hadCameras = useRef(hasCameras);
    const recent = useAppSelector(state => state.recordingStatus.recent);
    const [wantsCameras, setWantsCameras] = useState(false);
    const [isHidden, setIsHidden] = useState(() => !splashShowsOnLaunch());
    const dialog = useRef<HTMLDialogElement>(null), pressedBeside = useRef(false);

    useLayoutEffect(() => {
        const element = dialog.current!;
        element.showModal();
        // Not the first of its buttons: the highlighted one is what Enter stands for.
        element.focus();
        return () => {
            element.close();
            // That gives the focus back to the house button, whose tooltip would then stay.
            if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
        };
    }, []);
    useEffect(() => { if (hasCameras && !hadCameras.current) onClose(); }, [hasCameras, onClose]);
    // Not while recording: listing them keeps the server busy for seconds.
    useEffect(() => { if (isServerThere && !isRecording) void dispatch(fetchAllRecordings()); }, [dispatch, isServerThere, isRecording]);
    // Right after the launch the server takes a few seconds to be there. If it does not start, the reason stands in the window.
    useEffect(() => {
        if (startError && startError !== startErrorBefore.current) { onClose(); return; }
        if (!wantsCameras || !(isServerThere || startError)) return;
        navigate('/streaming');
        onClose();
        if (!hasCameras) void dispatch(connectChosenCameras());
    }, [wantsCameras, isServerThere, startError, hasCameras, dispatch, navigate, onClose]);

    const connect = () => setWantsCameras(true);
    const showPlayback = () => { navigate('/playback'); onClose(); };
    const onlyInApp = isElectron ? {} : {disabled: true, title: 'Only in the desktop app'};
    return <dialog ref={dialog} className="splash" tabIndex={-1} aria-label={t('welcomeTitle')}
        onCancel={event => { event.preventDefault(); onClose(); }}
        onMouseDown={event => { pressedBeside.current = event.target === event.currentTarget; }}
        onClick={event => { if (pressedBeside.current && event.target === event.currentTarget) onClose(); }}
        onKeyDown={event => { if (event.key === 'Enter' && event.target === event.currentTarget) connect(); }}>
        <header><img src="./freemocap-logo.png" alt=""/><div><h1>FreeMoCap</h1><Version/></div></header>
        <div className="splash-columns">
            <section aria-label={t('splash.start')}>
                <h2>{t('splash.start')}</h2>
                <Entry icon="videocamera-icon" isMain={!hasCameras} aria-busy={wantsCameras} onClick={connect}>{wantsCameras ? t('connecting') : t('connectToCameras')}</Entry>
                <Entry icon="subfolder-icon" {...onlyInApp} onClick={() => void dispatch(chooseRecording()).then(isPicked => { if (isPicked) showPlayback(); })}>{t('splash.openRecording')}</Entry>
                <Entry icon="importVideos-icon" {...onlyInApp} onClick={onImport}>{t('splash.importVideos')}</Entry>
                <Entry icon="learn-icon" onClick={() => { onClose(); startTour('getting-started'); }}>{t('menuTakeTour')}</Entry>
            </section>
            {recent.length > 0 ? <Recent recordings={recent} onOpen={recording => { dispatch(recordingOpened(recording)); showPlayback(); }} onOpenAll={showPlayback}/> : <QuickSetup/>}
        </div>
        <footer>
            <nav>
                <button type="button" onClick={() => openInBrowser(EXTERNAL_URLS.DOCS)}>{t('documentation')}</button>
                <button type="button" onClick={() => openInBrowser(EXTERNAL_URLS.DISCORD)}>Discord</button>
                <button type="button" onClick={() => openInBrowser(EXTERNAL_URLS.GITHUB_ISSUES)}>{t('splash.reportBug')}</button>
                <Checkbox className="splash-hide" label={t('splash.hide')} checked={isHidden}
                    onChange={event => { setIsHidden(event.target.checked); setSplashShowsOnLaunch(!event.target.checked); }}/>
            </nav>
            <p>{t('splash.notice')}</p>
            <button type="button" className="splash-clearance" onClick={() => openInBrowser(EXTERNAL_URLS.FDA_CLEARANCE)}>{t('splash.clearance')}</button>
        </footer>
    </dialog>;
}

/** What greets the user, after Blender's: a picture, what can be started, the recordings worked on last. It lies over the
 *  window without any color showing through, so that its one highlighted entry has no rival. */
export function SplashScreen({open, onClose}: {open: boolean; onClose: () => void}) {
    const dispatch = useAppDispatch(), navigate = useNavigate();
    const [isImporting, setIsImporting] = useState(false);
    return <>
        {open && <Splash onClose={onClose} onImport={() => { onClose(); setIsImporting(true); }}/>}
        {/* Not there before: it looks for ffmpeg only once, and the server may still be starting. */}
        {isImporting && <ImportVideosModal open onClose={() => setIsImporting(false)}
            onImported={() => { navigate('/playback'); void dispatch(fetchAllRecordings()); }}/>}
    </>;
}
