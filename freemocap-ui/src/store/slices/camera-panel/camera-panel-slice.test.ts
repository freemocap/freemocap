import assert from 'node:assert/strict';
import {test} from 'node:test';
import type {UnknownAction} from '@reduxjs/toolkit';
import {cameraPanelSlice, cameraPanelToggled} from './camera-panel-slice';

const after = (...actions: UnknownAction[]) => actions.reduce(cameraPanelSlice.reducer, cameraPanelSlice.getInitialState());

test('both sections are open at first, without the extra layers', () => {
    assert.deepEqual(after().view, {groupOpen: true, availableOpen: true, histograms: false, details: false});
});

test('switching the histograms on opens the group they are in', () => {
    const {view} = after(cameraPanelToggled('groupOpen'), cameraPanelToggled('histograms'));
    assert.deepEqual([view.groupOpen, view.histograms], [true, true]);
    assert.equal(after(cameraPanelToggled('histograms'), cameraPanelToggled('groupOpen'), cameraPanelToggled('histograms')).view.groupOpen, false,
        'switching them off leaves it as it is');
});
