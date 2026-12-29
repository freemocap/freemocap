import {createSlice, PayloadAction} from '@reduxjs/toolkit';
import {VideoFile, VideosState} from './videos-types';
import {loadVideos, openVideoFile} from './videos-thunks';


const initialState: VideosState = {
    folder: '',
    files: [],
    selectedFile: null,
    isLoading: false,
    error: null,
    playbackState: {
        isPlaying: false,
        currentTime: 0,
        duration: 0,
        volume: 1,
        playbackRate: 1,
    },
};

export const videosSlice = createSlice({
    name: 'videos',
    initialState,
    reducers: {
        videoFolderSet: (state, action: PayloadAction<string>) => {
            state.folder = action.payload;
        },
        videoFilesSet: (state, action: PayloadAction<VideoFile[]>) => {
            state.files = action.payload;
        },
        videoFileSelected: (state, action: PayloadAction<VideoFile | null>) => {
            state.selectedFile = action.payload;
            if (action.payload) {
                state.playbackState = {
                    ...state.playbackState,
                    isPlaying: false,
                    currentTime: 0,
                    duration: 0,
                };
            }
        },
        playbackStateUpdated: (
            state,
            action: PayloadAction<Partial<VideosState['playbackState']>>
        ) => {
            state.playbackState = { ...state.playbackState, ...action.payload };
        },
        videosCleared: () => initialState,
    },
    extraReducers: (builder) => {
        builder
            // Load videos
            .addCase(loadVideos.pending, (state) => {
                state.isLoading = true;
            })
            .addCase(loadVideos.fulfilled, (state) => {
                state.isLoading = false;
            })
            .addCase(loadVideos.rejected, (state, action) => {
                state.isLoading = false;
                state.error = action.error.message || 'Failed to load videos';
            })
            // Open video file
            .addCase(openVideoFile.fulfilled, (state, action) => {
                if (!action.payload.success && action.payload.error) {
                    state.error = action.payload.error.message || 'Failed to open video';
                }
            });
    },
});

export const {
    videoFolderSet,
    videoFilesSet,
    videoFileSelected,
    playbackStateUpdated,
    videosCleared,
} = videosSlice.actions;
