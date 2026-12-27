import {createSlice, type PayloadAction} from '@reduxjs/toolkit';
import {loadFromStorage} from '@/store/persistence';

/** What the camera panel shows. It stays the way it was left. */
export interface CameraPanelView {
    groupOpen: boolean;
    availableOpen: boolean;
    histograms: boolean;
    details: boolean;
}

interface CameraPanelState {
    view: CameraPanelView;
}

const initialState: CameraPanelState = {
    view: {
        groupOpen: true, availableOpen: true, histograms: false, details: false,
        ...loadFromStorage<Partial<CameraPanelView>>('cameraPanel.view', {}),
    },
};

export const cameraPanelSlice = createSlice({
    name: 'cameraPanel',
    initialState,
    reducers: {
        cameraPanelToggled: (state, {payload: part}: PayloadAction<keyof CameraPanelView>) => {
            state.view[part] = !state.view[part];
            // The histograms are in the rows of the group.
            if (part === 'histograms' && state.view.histograms) state.view.groupOpen = true;
        },
    },
});

export const {cameraPanelToggled} = cameraPanelSlice.actions;
