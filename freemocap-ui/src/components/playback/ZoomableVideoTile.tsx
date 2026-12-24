import React, {useCallback, useRef} from 'react';
import {useTranslation} from 'react-i18next';
import {useZoomTransform} from '@/hooks/useZoomTransform';
import type {PlaybackController} from './usePlaybackController';
import {IS_MAC} from '@/utils/platform';

interface ZoomableVideoTileProps {
    videoId: string;
    streamUrl: string;
    filename: string;
    showOverlays: boolean;
    hasError: boolean;
    setVideoRef: PlaybackController['setVideoRef'];
    /** Reports the width / height of the picture once it is known. */
    onAspect?: (videoId: string, aspect: number) => void;
    setFrameOverlayRef: PlaybackController['setFrameOverlayRef'];
}

export const ZoomableVideoTile: React.FC<ZoomableVideoTileProps> = ({
    videoId,
    streamUrl,
    filename,
    showOverlays,
    hasError,
    setVideoRef,
    onAspect,
    setFrameOverlayRef,
}) => {
    const containerRef = useRef<HTMLDivElement>(null);
    const registerVideo = useCallback((element: HTMLVideoElement | null): void => {
        setVideoRef(videoId, element);
    }, [videoId, setVideoRef]);
    const { zoomWrapperStyle, cursor, containerHandlers } = useZoomTransform(containerRef);
    const { t } = useTranslation();
    const reportAspect = ({currentTarget: {videoWidth, videoHeight}}: React.SyntheticEvent<HTMLVideoElement>): void => {
        if (videoWidth && videoHeight) onAspect?.(videoId, videoWidth / videoHeight);
    };

    return (
        <div
            ref={containerRef}
            className="w-full h-full overflow-hidden pos-rel"
            style={{
                backgroundColor: '#000',
                cursor,
                ...(IS_MAC && {containerType: 'size'}),
            }}
            {...containerHandlers}
        >
            <div style={zoomWrapperStyle}>
                <video playsInline muted
                    ref={registerVideo}
                    onLoadedMetadata={reportAspect}
                    onResize={reportAspect}
                    className="w-full h-full block"
                    style={{ objectFit: 'contain' }}
                />
            </div>

            {hasError && (
                <div className="pos-abs inset-0 flex flex-col items-center justify-center gap-1 p-4 text-center z-5" style={{
                    backgroundColor: 'rgba(0, 0, 0, 0.85)',
                    color: 'var(--color-danger-text)',
                }}>
                    <span className="text sm" style={{fontWeight: 600}}>{t("videoPlaybackError")}</span>
                    <span className="text xs" style={{color: '#aaa', wordBreak: 'break-all'}}>{filename}</span>
                </div>
            )}

            {showOverlays && (
                <>
                    <canvas width={210} height={18}
                        ref={(el) => setFrameOverlayRef(videoId, el)}
                        className={`pos-abs top-6 right-6 z-10${IS_MAC ? ' tile-frame-number' : ''}`}
                        style={{
                            backgroundColor: 'rgba(0, 0, 0, 0.75)',
                            borderRadius: '3px',
                            ...(IS_MAC && {maxWidth: 'calc(100% - 12px)', height: 'auto'}),
                            userSelect: 'none', pointerEvents: 'none',
                        }}
                    />

                    <div title={filename} className={`pos-abs bottom-6 left-6 z-10${IS_MAC ? ' tile-label' : ''}`} style={{
                        maxWidth: 'calc(100% - 12px)', boxSizing: 'border-box',
                        overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap',
                        backgroundColor: 'rgba(0, 0, 0, 0.75)',
                        color: '#ccc', padding: '2px 8px', borderRadius: '3px',
                        fontSize: '11px',
                        fontFamily: 'var(--font-mono)',
                        userSelect: 'none',
                    }}>
                        {filename}
                    </div>

                </>
            )}
        </div>
    );
};

ZoomableVideoTile.displayName = 'ZoomableVideoTile';
