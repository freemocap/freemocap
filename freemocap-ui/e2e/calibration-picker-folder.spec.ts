import {test, expect} from '@playwright/test';
import {build} from 'esbuild';
import fs from 'node:fs';
import path from 'node:path';

test('calibration file pickers open in the calibrations folder of the current data folder', async ({}, testInfo) => {
    const settings = testInfo.outputPath('settings');
    const data = testInfo.outputPath('data');
    fs.mkdirSync(data, {recursive: true});
    const outfile = testInfo.outputPath('base-folder.cjs');
    await build({
        entryPoints: [path.resolve('electron/main/base-folder.ts')], bundle: true, platform: 'node', format: 'cjs', outfile,
        plugins: [{name: 'electron', setup(builder) {
            builder.onResolve({filter: /^electron$/}, () => ({path: 'electron', namespace: 'mock'}));
            builder.onLoad({filter: /.*/, namespace: 'mock'}, () => ({contents: `export const app = {getPath: () => ${JSON.stringify(settings)}};`}));
        }}],
    });
    const {default: folders} = await import(outfile);
    folders.setBaseDataFolder(data);
    expect(folders.getCalibrationPickerFolder()).toBe(data);
    fs.mkdirSync(path.join(data, 'calibrations'));
    expect(folders.getCalibrationPickerFolder()).toBe(path.join(data, 'calibrations'));
});
