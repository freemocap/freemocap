import React, {useCallback, useMemo, useState} from 'react';
import ReactGridLayout, {noCompactor} from 'react-grid-layout';
import 'react-grid-layout/css/styles.css';
import 'react-resizable/css/styles.css';
import {useTranslation} from 'react-i18next';
import type {PlaybackController} from './usePlaybackController';
import {ZoomableVideoTile} from './ZoomableVideoTile';
import {useGridLayout} from '@/hooks/useGridLayout';
import {useVideoTiles} from '@/hooks/useVideoTiles';
import {IS_MAC} from '@/utils/platform';

const NO_ASPECTS: Record<string, number> = {};

interface VideoEntry {
    videoId: string;
    filename: string;
    streamUrl: string;
}

export interface PlaybackSettings {
    showOverlays: boolean;
    timestampFormat: 'timecode' | 'seconds';
}

interface SyncedVideoPlayerProps {
    videos: VideoEntry[];
    manualColumns: number | null;
    resetKey: number;
    rearrangeKey: number;
    controller: PlaybackController;
}

export const SyncedVideoPlayer: React.FC<SyncedVideoPlayerProps> = ({
    videos,
    manualColumns,
    resetKey,
    rearrangeKey,
    controller,
}) => {
    const {t} = useTranslation();

    const {
        settings,
        allReady,
        videosReady,
        erroredVideos,
        setVideoRef,
        setFrameOverlayRef,
    } = controller;

    const videoIds = useMemo(() => {
        const ids = videos.map(v => v.videoId);
        // The server sorts names as text, which puts camera 10 before camera 2.
        return IS_MAC ? ids.sort((a, b) => a.localeCompare(b, undefined, {numeric: true})) : ids;
    }, [videos]);

    const [aspects, setAspects] = useState(NO_ASPECTS);
    const handleAspect = useCallback((videoId: string, aspect: number): void => {
        setAspects(known => known[videoId] === aspect ? known : {...known, [videoId]: aspect});
    }, []);
    // Videos open one after another: wait for all of them instead of rearranging for each.
    const shapesKnown = videoIds.every(id => aspects[id] || erroredVideos.has(id));

    // IS_MAC never changes, so the same hook runs on every render.
    const {
        containerRef,
        width,
        layout,
        gridHandlers,
        gridConfig,
        compactor,
    } = IS_MAC ? useVideoTiles({
        itemIds: videoIds,
        aspects: shapesKnown ? aspects : NO_ASPECTS,
        gap: 2,
        frame: 0,
        manualColumns,
        resetKey,
        rearrangeKey,
    }) : {compactor: noCompactor, ...useGridLayout({
        itemIds: videoIds,
        margin: [2, 2],
        manualColumns,
        resetKey,
        measureParent: true,
    })};

    if (videos.length === 0) {
        return (
            <div
                ref={containerRef}
                className="flex items-center justify-center h-full"
                style={{color: 'var(--color-text-secondary)'}}
            >
                <p className="text md text-gray">{t("noVideosLoaded")}</p>
            </div>
        );
    }

    return (
        <div
            ref={containerRef}
            className="br-2 pos-rel overflow-hidden w-full h-full"
            
        >
            <ReactGridLayout
                width={width}
                layout={layout}
                gridConfig={gridConfig}
                dragConfig={{enabled: true}}
                resizeConfig={{enabled: true}}
                compactor={compactor}
                {...gridHandlers}
            >
                {videos.map((video) => (
                    <div
                        key={video.videoId}
                        className="video-feed-tile overflow-hidden br-1"
                      
                    >
                        <ZoomableVideoTile
                            videoId={video.videoId}
                            streamUrl={video.streamUrl}
                            filename={video.filename}
                            showOverlays={settings.showOverlays}
                            hasError={erroredVideos.has(video.videoId)}
                            setVideoRef={setVideoRef}
                            onAspect={IS_MAC ? handleAspect : undefined}
                            setFrameOverlayRef={setFrameOverlayRef}
                        />
                    </div>
                ))}
            </ReactGridLayout>

            {!allReady && videos.length > 0 && (
                <div className="pos-abs bottom-0 left-0 right-0 z-10 text-center">
                    <p className="text sm m-0">{t("loadingVideos", {ready: videosReady, total: videos.length})}</p>
                </div>
            )}
        </div>
    );
};
