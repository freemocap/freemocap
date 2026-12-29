import {recordingLocationKey} from '@/services/recording/recording-location';
import {createSlice} from '@reduxjs/toolkit';
import {RootState} from '@/store/root-state-types';
import {RecordingStatus} from '@/types/recording-status';
import {loadFromStorage} from '@/store/persistence';
import {recentRecordings, type RecentRecording} from './recent-recordings';
import {fetchRecordingStatus, fetchAllRecordings, RecordingListEntry} from './recording-status-thunks';

export interface PerRecordingStatusState {
    status: RecordingStatus | null;
    isLoading: boolean;
    error: string | null;
    fetchedAt: number | null;
}

export interface RecordingStatusState {
    byRecordingId: Record<string, PerRecordingStatusState>;
    recordingsList: RecordingListEntry[];
    recordingsParentDirectory: string | null;
    recordingsFetchedAt: number | null;
    recordingsIsLoading: boolean;
    /** For the splash screen. Remembered, since the server takes seconds to start and to list them. */
    recent: RecentRecording[];
}

const initialState: RecordingStatusState = {
    byRecordingId: {},
    recordingsList: [],
    recordingsParentDirectory: null,
    recordingsFetchedAt: null,
    recordingsIsLoading: false,
    recent: loadFromStorage<RecentRecording[]>('recentRecordings', []),
};

const emptyEntry = (): PerRecordingStatusState => ({
    status: null,
    isLoading: false,
    error: null,
    fetchedAt: null,
});

export const recordingStatusSlice = createSlice({
    name: 'recordingStatus',
    initialState,
    reducers: {},
    extraReducers: (builder) => {
        builder
            .addCase(fetchRecordingStatus.pending, (state, action) => {
                const id = recordingLocationKey(action.meta.arg.recordingId, action.meta.arg.recordingParentDirectory);
                const prev = state.byRecordingId[id] ?? emptyEntry();
                state.byRecordingId[id] = {...prev, isLoading: true, error: null};
            })
            .addCase(fetchRecordingStatus.fulfilled, (state, action) => {
                const {status} = action.payload;
                const id = recordingLocationKey(action.meta.arg.recordingId, action.meta.arg.recordingParentDirectory);
                state.byRecordingId[id] = {
                    status,
                    isLoading: false,
                    error: null,
                    fetchedAt: Date.now(),
                };
            })
            .addCase(fetchRecordingStatus.rejected, (state, action) => {
                const id = recordingLocationKey(action.meta.arg.recordingId, action.meta.arg.recordingParentDirectory);
                const prev = state.byRecordingId[id] ?? emptyEntry();
                state.byRecordingId[id] = {
                    ...prev,
                    isLoading: false,
                    error: action.payload?.error ?? 'Failed to fetch recording status',
                };
            })
            .addCase(fetchAllRecordings.pending, (state) => {
                state.recordingsIsLoading = true;
            })
            .addCase(fetchAllRecordings.fulfilled, (state, action) => {
                const {recordings, fetchedAt, recordingParentDirectory} = action.payload;
                state.recordingsList = recordings;
                state.recent = recentRecordings(recordings);
                state.recordingsParentDirectory = recordingParentDirectory;
                state.recordingsFetchedAt = fetchedAt;
                state.recordingsIsLoading = false;
                // Populate per-recording status entries from the batch response
                for (const rec of recordings) {
                    if (rec.status) {
                        state.byRecordingId[recordingLocationKey(rec.name, recordingParentDirectory)] = {
                            status: rec.status,
                            isLoading: false,
                            error: null,
                            fetchedAt,
                        };
                    }
                }
            })
            .addCase(fetchAllRecordings.rejected, (state) => {
                state.recordingsIsLoading = false;
            });
    },
});

export const selectRecordingStatusEntry = (recordingId: string | null | undefined, parent?: string | null) =>
    (state: RootState): PerRecordingStatusState | null => {
        if (!recordingId) return null;
        return state.recordingStatus.byRecordingId[recordingLocationKey(recordingId, parent)] ?? null;
    };

export const selectRecordingsList = (state: RootState) =>
    state.recordingStatus.recordingsList;

export const selectRecordingsParentDirectory = (state: RootState) =>
    state.recordingStatus.recordingsParentDirectory;

export const selectRecordingsFetchedAt = (state: RootState) =>
    state.recordingStatus.recordingsFetchedAt;

export const selectRecordingsIsLoading = (state: RootState) =>
    state.recordingStatus.recordingsIsLoading;

export default recordingStatusSlice.reducer;
