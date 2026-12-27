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
    /** The cameras picked by their number, which the next keys are for. None means all of the group. */
    pickedIds: string[];
}

const initialState: CameraPanelState = {
    view: {
        groupOpen: true, availableOpen: true, histograms: false, details: false,
        ...loadFromStorage<Partial<CameraPanelView>>('cameraPanel.view', {}),
    },
    pickedIds: [],
};

export const cameraPanelSlice = createSlice({
    name: 'cameraPanel',
    initialState,
    reducers: {
        cameraPanelToggled: (state, {payload: part}: PayloadAction<keyof CameraPanelView>) => {
            state.view[part] = !state.view[part];
            // The histograms are in the rows of the group.
            if (part === 'histograms' && state.view.histograms) state.view.groupOpen = true;
            if (!state.view.groupOpen) state.pickedIds = [];
        },
        camerasPicked: (state, action: PayloadAction<string[]>) => {
            state.pickedIds = action.payload;
        },
    },
});

export const {cameraPanelToggled, camerasPicked} = cameraPanelSlice.actions;
