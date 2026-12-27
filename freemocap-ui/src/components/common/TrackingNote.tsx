import {useEffect, useState} from 'react';
import IconButton from '@/components/ui-components/IconButton';
import {requestTrackingNote, type TrackingNoteText} from '@/services/server/pipeline-setup';
import {useAppSelector} from '@/store/hooks';

const POLL_MS = 2000;

/** Tells the user when the running real-time tracking could not use the graphics card, or uses software that failed a test. */
export function TrackingNote() {
    const pipelineId = useAppSelector(state => state.realtime.isConnected ? state.realtime.pipelineId : null);
    const [note, setNote] = useState<TrackingNoteText | null>(null);
    useEffect(() => {
        setNote(null);
        if (!pipelineId) return;
        const controller = new AbortController();
        // The models load after the pipeline starts, and a change of the settings loads them again.
        const timer = setInterval(() => {
            requestTrackingNote(controller.signal).then(result => {
                if (!controller.signal.aborted) setNote(result);
            }).catch(() => {}); // the next poll reads it again
        }, POLL_MS);
        return () => {clearInterval(timer); controller.abort();};
    }, [pipelineId]);
    const [dismissed, setDismissed] = useState<string | null>(null);
    if (!note || (note.dismissible && note.text === dismissed)) return null;
    return <div className="toast-notification" role="status">
        <div className="flex flex-row items-center justify-content-space-between gap-1">
            <p className="text sm">{note.text}</p>
            {note.dismissible && <IconButton icon="clear-icon" iconSize="icon-size-12" onClick={() => setDismissed(note.text)} title="Dismiss"/>}
        </div>
    </div>;
}
