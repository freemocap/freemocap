import {createAsyncThunk} from '@reduxjs/toolkit';
import {electronIpc} from "@/services/electron-ipc/electron-ipc";
import {VideoFile} from "@/store";

export const loadVideos = createAsyncThunk<
    { success: boolean },
    { folder: string; files: VideoFile[] }
>('videos/load', async ({ folder }) => {
    if (!electronIpc) {
        throw new Error('Electron API not available');
    }

    const success = await electronIpc.fileSystem.openFolder.mutate({ path: folder });
    if (!success) {
        throw new Error('Failed to open folder');
    }
    return { success: true };
});

export const openVideoFile = createAsyncThunk<
    { success: boolean; error?: Error },
    string
>('videos/openFile', async (filePath) => {
    if (!electronIpc) {
        return { success: false, error: new Error('Electron API not available') };
    }

    try {
        const idx = Math.max(filePath.lastIndexOf('/'), filePath.lastIndexOf('\\'));
        const folderPath = idx >= 0 ? filePath.substring(0, idx) : filePath;
        await electronIpc.fileSystem.openFolder.mutate({ path: folderPath });
        return { success: true };
    } catch (error) {
        console.error('Failed to open video file:', error);
        return {
            success: false,
            error: error instanceof Error ? error : new Error('Unknown error'),
        };
    }
});
