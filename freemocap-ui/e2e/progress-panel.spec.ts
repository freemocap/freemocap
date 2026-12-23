import {test, expect} from '@playwright/test';
import {build} from 'esbuild';
import path from 'node:path';

test.use({channel: process.env.PLAYWRIGHT_CHANNEL});

test('progress panel stays bounded and clearing real cards survives new tasks', async ({page}) => {
    page.on('pageerror', error => {throw error;});
    await page.setViewportSize({width: 1000, height: 700});
    await page.route('http://localhost:53117/', route => route.fulfill({contentType:'text/html',body:'<div id="root"></div>'}));
    await page.goto('http://localhost:53117/');
    const bundle = await build({stdin:{resolveDir:path.resolve('.'),loader:'tsx',contents:`
        import './src/styles/App.css';
        import React from 'react';
        import {createRoot} from 'react-dom/client';
        import {Provider} from 'react-redux';
        import {MemoryRouter} from 'react-router-dom';
        import {store} from './src/store/store';
        import {taskSnapshotReceived,pipelineSnackbarShown} from './src/store/slices/pipelines/pipelines-slice';
        import Panel from './src/components/pipeline-progress/PipelineProgressSnackbar';
        const tasks=Array.from({length:20},(_,index)=>({task_id:'task-'+index,task_type:'calibration',revision:1,status:'complete',
            recording:{base_directory:'/test',recording_name:'recording-'+index,full_path:'/test/recording-'+index},
            progress:{phase:'complete',progress_fraction:1,detail:'Finished'},cameras:[],created_at:'2026-09-10T00:00:00Z',updated_at:'2026-09-10T00:01:00Z'}));
        const snapshot={server_instance_id:'10000000-0000-4000-8000-000000000000',revision:1,recording_owners:[],tasks};
        store.dispatch(taskSnapshotReceived(snapshot));store.dispatch(pipelineSnackbarShown());
        Object.assign(window,{startTask:()=>store.dispatch(taskSnapshotReceived({...snapshot,revision:2,tasks:[...tasks,
            {...tasks[0],task_id:'new-task',status:'running',recording:{base_directory:'/test',recording_name:'Current recording',full_path:'/test/Current recording'},progress:{phase:'setting_up',progress_fraction:null,detail:'Preparing task'}}]}))});
        createRoot(document.getElementById('root')!).render(<Provider store={store}><MemoryRouter><Panel/></MemoryRouter></Provider>);
    `},bundle:true,write:false,outdir:'progress-panel-test',format:'esm',alias:{'@':path.resolve('src')},
        loader:{'.yaml':'text','.svg':'dataurl','.webp':'dataurl','.png':'dataurl','.woff':'dataurl','.woff2':'dataurl','.ttf':'dataurl'},
        external:['/images/*','../images/*','../assets/icons/import-icon.svg'],
        plugins:[{name:'host-boundary',setup(builder){
            builder.onResolve({filter:/^@\/services$/},()=>({path:'host',namespace:'host'}));
            builder.onLoad({filter:/.*/,namespace:'host'},()=>({contents:'export const useElectronIPC=()=>({api:null,isElectron:false}); export const serverUrls={};',loader:'ts'}));
        }}]});
    for(const file of bundle.outputFiles){
        if(file.path.endsWith('.css'))await page.addStyleTag({content:file.text});
        else await page.addScriptTag({content:file.text,type:'module'});
    }
    const panel=page.locator('.snackbar-main-container-modal');
    await expect(page.getByRole('button',{name:'Dismiss pipeline',exact:true})).toHaveCount(20);
    const bounds=(await panel.boundingBox())!;
    expect(bounds.y).toBeGreaterThanOrEqual(0);
    expect(bounds.height).toBeLessThanOrEqual(420);
    const innerContent = page.locator('.inner-content');
    expect(await innerContent.evaluate(element => getComputedStyle(element).overflowY)).toBe('auto');
    expect(await innerContent.evaluate(element => element.scrollHeight > element.clientHeight)).toBe(true);
    const scrolledTop = await innerContent.evaluate(element => {
        element.scrollTop = 300;
        return element.scrollTop;
    });
    expect(scrolledTop).toBeGreaterThan(0);
    await page.getByRole('button',{name:'Dismiss finished pipelines',exact:true}).click();
    await expect(page.getByRole('button',{name:'Dismiss pipeline',exact:true})).toHaveCount(0);
    await page.evaluate(()=>(window as unknown as {startTask:()=>void}).startTask());
    await expect(page.getByRole('button',{name:'Dismiss pipeline',exact:true})).toHaveCount(1);
    await expect(panel).toContainText('Current recording');
    await expect(page.getByRole('button',{name:'Stop all posthoc jobs',exact:true}).locator('.stop-alert-icon')).toHaveCount(1);
    await expect(page.getByRole('button',{name:'Close progress panel',exact:true})).toBeVisible();
    await page.screenshot({path:'test-results/progress-panel.png',animations:'disabled'});
});

test('stacked operation bars scroll and auto-follow the active operation unless scrolled away', async ({page}) => {
    page.on('pageerror', error => {throw error;});
    await page.setViewportSize({width: 1000, height: 700});
    await page.route('http://localhost:53117/', route => route.fulfill({contentType: 'text/html', body: '<div id="root"></div>'}));
    await page.goto('http://localhost:53117/');
    const bundle = await build({stdin: {resolveDir: path.resolve('.'), loader: 'tsx', contents: `
        import './src/styles/App.css';
        import React from 'react';
        import {createRoot} from 'react-dom/client';
        import {Provider} from 'react-redux';
        import {MemoryRouter} from 'react-router-dom';
        import {store} from './src/store/store';
        import {taskSnapshotReceived, pipelineSnackbarShown} from './src/store/slices/pipelines/pipelines-slice';
        import Panel from './src/components/pipeline-progress/PipelineProgressSnackbar';
        import fullPlan from './src/components/processing-graph/fixtures/plan-full.json';
        const opIds = fullPlan.plan.topological_order;
        let revision = 1;
        function dispatchActiveOp(targetId) {
            const activeIndex = opIds.indexOf(targetId);
            const operations = opIds.map((operation_id, idx) => ({
                operation_id,
                label: operation_id,
                status: idx < activeIndex ? 'complete' : idx === activeIndex ? 'running' : 'waiting',
                progress_fraction: idx < activeIndex ? 1 : null,
                completed: null,
                total: null,
                unit: null,
                items: [],
                detail: '',
                elapsed_seconds: null,
                seconds_per_motion_frame: null,
            }));
            store.dispatch(taskSnapshotReceived({
                server_instance_id: '10000000-0000-4000-8000-000000000001',
                revision: revision++,
                recording_owners: [],
                tasks: [{
                    task_id: 'mocap-run',
                    task_type: 'mocap',
                    revision,
                    status: 'running',
                    recording: {base_directory: '/test', recording_name: 'staged-run', full_path: '/test/staged-run'},
                    progress: {phase: 'setting_up', progress_fraction: null, detail: ''},
                    plan: fullPlan.plan,
                    operations,
                    cameras: [],
                    created_at: '2026-09-10T00:00:00Z',
                    updated_at: '2026-09-10T00:01:00Z',
                }],
            }));
        }
        dispatchActiveOp('load_and_track');
        store.dispatch(pipelineSnackbarShown());
        Object.assign(window, {dispatchActiveOp});
        createRoot(document.getElementById('root')!).render(<Provider store={store}><MemoryRouter><Panel/></MemoryRouter></Provider>);
    `}, bundle: true, write: false, outdir: 'progress-panel-scroll-test', format: 'esm', alias: {'@': path.resolve('src')},
        loader: {'.yaml': 'text', '.svg': 'dataurl', '.webp': 'dataurl', '.png': 'dataurl', '.woff': 'dataurl', '.woff2': 'dataurl', '.ttf': 'dataurl'},
        external: ['/images/*', '../images/*', '../assets/icons/import-icon.svg'],
        plugins: [{name: 'host-boundary', setup(builder) {
            builder.onResolve({filter: /^@\/services$/}, () => ({path: 'host', namespace: 'host'}));
            builder.onLoad({filter: /.*/, namespace: 'host'}, () => ({contents: 'export const useElectronIPC=()=>({api:null,isElectron:false}); export const serverUrls={};', loader: 'ts'}));
        }}]});
    for (const file of bundle.outputFiles) {
        if (file.path.endsWith('.css')) await page.addStyleTag({content: file.text});
        else await page.addScriptTag({content: file.text, type: 'module'});
    }
    const innerContent = page.locator('.inner-content');
    await expect(page.locator('[data-operation-id="load_and_track"]')).toHaveAttribute('data-status', 'running');
    expect(await innerContent.evaluate(el => getComputedStyle(el).overflowY)).toBe('auto');
    expect(await innerContent.evaluate(el => el.scrollHeight > el.clientHeight)).toBe(true);

    const trackStyle = await page.locator('.sub-progress-track').first().evaluate(el => ({
        overflow: getComputedStyle(el).overflow,
        bg: getComputedStyle(el).backgroundColor,
    }));
    expect(trackStyle.overflow).toBe('hidden');
    expect(trackStyle.bg).not.toBe('rgba(0, 0, 0, 0)');

    // Advance to an operation below the fold; panel should auto-scroll to show it.
    await page.evaluate(() => (window as unknown as {dispatchActiveOp: (id: string) => void}).dispatchActiveOp('reconstruct_skeletons'));
    await expect(page.locator('[data-operation-id="reconstruct_skeletons"]')).toHaveAttribute('data-status', 'running');
    await expect.poll(async () => innerContent.evaluate(el => el.scrollTop)).toBeGreaterThan(0);

    const isActiveInView = await page.evaluate(() => {
        const container = document.querySelector('.inner-content')!.getBoundingClientRect();
        const active = document.querySelector('[data-operation-id="reconstruct_skeletons"]')!.getBoundingClientRect();
        return active.top >= container.top && active.bottom <= container.bottom;
    });
    expect(isActiveInView).toBe(true);

    // Manually scroll back to the top so the active row is out of view; advancing should respect user scroll.
    await innerContent.evaluate(el => new Promise<void>(resolve => {
        el.addEventListener('scroll', () => resolve(), {once: true});
        el.scrollTop = 0;
    }));
    await page.evaluate(() => (window as unknown as {dispatchActiveOp: (id: string) => void}).dispatchActiveOp('save_recording'));
    await expect(page.locator('[data-operation-id="save_recording"]')).toHaveAttribute('data-status', 'running');
    expect(await innerContent.evaluate(el => el.scrollTop)).toBe(0);
});

