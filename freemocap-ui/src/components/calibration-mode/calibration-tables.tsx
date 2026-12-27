import type {ReactNode} from 'react';
import type {CalibrationCamera} from './calibration-cameras';
import {formatPx, sharedViewsOf, type CameraRow, type PairViews} from './calibration-numbers';

export function CameraName({camera, short = false}: {camera: CalibrationCamera; short?: boolean}) {
    const name = `Camera ${camera.label}`;
    return <span className="calibration-camera-name" title={short ? name : undefined}>
        <i style={{background: camera.color}}/>{short ? camera.label : name}
    </span>;
}

function BoardMark({seen, isStarting}: {seen: boolean | null; isStarting: boolean}) {
    if (seen === null) return isStarting ? <i className="calibration-starting" role="img" aria-label="Starting"/> : '–';
    return <i className={`calibration-board-dot ${seen ? 'is-seen' : ''}`} role="img"
        aria-label={seen ? 'Sees the board' : 'Does not see the board'}/>;
}

export function CameraTable({title, aside, children, rows, isStarting = false}: {
    title: string; aside?: ReactNode; children?: ReactNode; rows: readonly CameraRow[]; isStarting?: boolean;
}) {
    const showsBoard = rows.some(row => row.seesBoard !== undefined);
    const showsViews = rows.some(row => row.sharedViews !== undefined);
    const showsError = rows.some(row => row.medianPx !== undefined);
    return <section>
        <h3>{title}{aside}</h3>
        {children}
        {rows.length > 0 && <table className="calibration-cameras">
            <colgroup><col/><col/><col/><col/><col/></colgroup>
            <thead>
                {showsError && <tr><th/><th/><th/><th colSpan={2} scope="colgroup"><span>Reprojection error, px</span></th></tr>}
                <tr>
                    <th/><th scope="col">{showsBoard && 'Board'}</th><th scope="col">{showsViews && 'Shared views'}</th>
                    <th scope="col">{showsError && 'Median'}</th><th scope="col">{showsError && '90th pct.'}</th>
                </tr>
            </thead>
            <tbody>{rows.map(({camera, seesBoard, sharedViews, medianPx, p90Px}) => <tr key={camera.id}>
                <th scope="row"><CameraName camera={camera}/></th>
                <td>{showsBoard && <BoardMark seen={seesBoard ?? null} isStarting={isStarting}/>}</td>
                <td>{showsViews && (sharedViews ?? '–')}</td>
                <td>{showsError && formatPx(medianPx)}</td>
                <td>{showsError && formatPx(p90Px)}</td>
            </tr>)}</tbody>
        </table>}
    </section>;
}

/** Every camera against every other one, with the same cameras in the same order on both sides. */
export function PairTable({cameras, pairs, wanted}: {
    cameras: readonly CalibrationCamera[]; pairs: readonly PairViews[] | null; wanted: number;
}) {
    if (cameras.length < 2) return null;
    return <section>
        <h3>Shared views per camera pair<span>of {wanted}</span></h3>
        <table className="calibration-pairs">
            <thead><tr><th/>{cameras.map(camera => <th key={camera.id} scope="col"><CameraName camera={camera} short/></th>)}</tr></thead>
            <tbody>{cameras.map(row => <tr key={row.id}>
                <th scope="row"><CameraName camera={row} short/></th>
                {cameras.map(column => {
                    if (column.id === row.id) return <td key={column.id} className="is-itself"/>;
                    if (pairs === null) return <td key={column.id}>–</td>;
                    const views = sharedViewsOf(pairs, row.id, column.id);
                    const share = Math.round(10 + 62 * Math.min(1, views / wanted));
                    return <td key={column.id} style={{background: `color-mix(in srgb, var(--color-shared-views) ${share}%, transparent)`}}>{views}</td>;
                })}
            </tr>)}</tbody>
        </table>
    </section>;
}
