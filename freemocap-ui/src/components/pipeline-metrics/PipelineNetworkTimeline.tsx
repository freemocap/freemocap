import React, {memo, useLayoutEffect, useMemo, useRef, useState} from 'react';
import {useTranslation} from 'react-i18next';
import {
    barWidthPercentInViewport,
    buildRulerTicks,
    formatBarDuration,
    formatDurationPrecise,
    formatRulerTick,
    type PipelineTimelineViewModel,
    type TimelineRowView,
    type VisibleTimelineWindow,
} from '@/components/pipeline-metrics/pipelineTimelineModel';
import {CATEGORY_COLORS} from '@/components/pipeline-metrics/pipelineTaskTopology';
import IconButton from '@/components/ui-components/IconButton';
import {useTimelineChartZoom} from '@/hooks/useTimelineChartZoom';
import '@/components/pipeline-metrics/pipeline-metrics.css';

// pipeline-metrics.css uses the same row height, label width and chart padding (the .pipeline-timeline-* rules).
const ROW_HEIGHT = 22;
const LABEL_WIDTH = 300;
const CHART_PADDING_RIGHT = 8;
const INDENT_PX = 14;

type Props = {
    model: PipelineTimelineViewModel;
    selectedTaskId: string | null;
    onSelectTask: (taskId: string | null) => void;
};

/** Parent-to-child links; the SVG scrolls with the rows it sits among. */
function TimelineLinks({model}: {model: PipelineTimelineViewModel}): React.ReactElement {
    const height = model.rows.length * ROW_HEIGHT;
    const paths = model.edges.map(edge => {
        const fromY = edge.fromRowIndex * ROW_HEIGHT + ROW_HEIGHT / 2;
        const toY = edge.toRowIndex * ROW_HEIGHT + ROW_HEIGHT / 2;
        const x1 = LABEL_WIDTH + 8;
        const x2 = LABEL_WIDTH + 24;
        const midX = (x1 + x2) / 2;
        return `M ${x1} ${fromY} C ${midX} ${fromY}, ${midX} ${toY}, ${x2} ${toY}`;
    });
    return (
        <svg className="pipeline-timeline-links" height={height}>
            {paths.map((d, i) => <path key={i} d={d} fill="none" stroke="currentColor" strokeOpacity={0.25} strokeWidth={1}/>)}
        </svg>
    );
}

const TimelineRow = memo(function TimelineRow({row, visibleWindow, selected, onSelect, isIncomplete}: {
    row: TimelineRowView;
    visibleWindow: VisibleTimelineWindow;
    selected: boolean;
    onSelect: () => void;
    isIncomplete: boolean;
}) {
    const {leftPct, widthPct, visible} = barWidthPercentInViewport(row, visibleWindow.visibleStartMs, visibleWindow.visibleDurationMs);
    const parentSpan = row.parentSpanStartMs != null && row.parentSpanEndMs != null
        ? barWidthPercentInViewport({barStartMs: row.parentSpanStartMs, barEndMs: row.parentSpanEndMs},
            visibleWindow.visibleStartMs, visibleWindow.visibleDurationMs)
        : null;
    const color = CATEGORY_COLORS[row.category];
    const durationLabel = formatBarDuration(row.durationMs);
    const tooltipText = `${row.description} (${formatDurationPrecise(row.durationMs)})`;

    const barRef = useRef<HTMLDivElement>(null);
    const labelRef = useRef<HTMLSpanElement>(null);
    const [labelFits, setLabelFits] = useState(false);
    useLayoutEffect(() => {
        const bar = barRef.current;
        const label = labelRef.current;
        if (!bar || !label || !visible) {
            setLabelFits(false);
            return;
        }
        const measure = () => setLabelFits(label.getBoundingClientRect().width <= bar.getBoundingClientRect().width);
        measure();
        const observer = new ResizeObserver(measure);
        observer.observe(bar);
        return () => observer.disconnect();
    }, [visible, widthPct, visibleWindow.visibleDurationMs, durationLabel]);

    const frameClass = row.frameNumber == null ? '' : row.frameNumber % 2 === 1 ? ' frame-odd' : ' frame-even';
    // The task category's colour, for the bar and its parent span.
    const barColor = {'--bar-color': color} as React.CSSProperties;
    return (
        <div onClick={onSelect}
            className={`pipeline-timeline-row${selected ? ' is-selected' : frameClass}${isIncomplete ? ' is-incomplete' : ''}`}>
            <div className="pipeline-timeline-label-col" style={{paddingLeft: 8 + row.indentLevel * INDENT_PX}}>
                <span title={tooltipText} className="pipeline-timeline-label">
                    {row.label}
                </span>
            </div>
            <div className="pipeline-timeline-chart-col">
                {parentSpan?.visible && <div className="pipeline-timeline-parent-span"
                    style={{...barColor, left: `${parentSpan.leftPct}%`, width: `${parentSpan.widthPct}%`}}/>}
                {visible && (
                    <div ref={barRef} title={tooltipText} className="pipeline-timeline-bar"
                        style={{...barColor, left: `${leftPct}%`, width: `${widthPct}%`}}>
                        <span ref={labelRef} className={`pipeline-timeline-bar-label${labelFits ? '' : ' is-hidden'}`}>
                            {durationLabel}
                        </span>
                    </div>
                )}
            </div>
        </div>
    );
});

export function PipelineNetworkTimeline({model, selectedTaskId, onSelectTask}: Props): React.ReactElement {
    const {t} = useTranslation();
    const {containerRef, visibleWindow, isZoomed, resetZoom, zoomIn, zoomOut, chartCursor, chartHandlers} = useTimelineChartZoom({
        baseStartMs: model.windowStartMs, baseDurationMs: model.windowDurationMs,
        labelWidthPx: LABEL_WIDTH, chartPaddingRightPx: CHART_PADDING_RIGHT,
    });
    const rulerTicks = useMemo(() => buildRulerTicks(visibleWindow.visibleDurationMs), [visibleWindow.visibleDurationMs]);
    const incompleteFrames = useMemo(() => new Set(model.incompleteFrames), [model.incompleteFrames]);
    const selectedRow = model.rows.find(row => row.taskId === selectedTaskId) ?? null;

    return (
        <div className="pipeline-timeline">
            <div className="pipeline-timeline-ruler">
                <div className="pipeline-timeline-ruler-controls">
                    <IconButton icon="minus-icon" title={t('zoomOut')} onClick={zoomOut}/>
                    <IconButton icon="plus-icon" title={t('zoomIn')} onClick={zoomIn}/>
                    {isZoomed && <IconButton icon="back-icon" title={t('resetZoom')} onClick={resetZoom}/>}
                </div>
                <div className="pipeline-timeline-ruler-ticks">
                    {rulerTicks.map(tick => (
                        <span key={tick} className="pipeline-timeline-tick"
                            style={{left: `${(tick / visibleWindow.visibleDurationMs) * 100}%`}}>
                            {formatRulerTick(tick + (visibleWindow.visibleStartMs - model.windowStartMs))}
                        </span>
                    ))}
                </div>
            </div>
            <div ref={containerRef as React.Ref<HTMLDivElement>}
                className="pipeline-timeline-rows" style={{cursor: chartCursor}} {...chartHandlers}>
                <TimelineLinks model={model}/>
                {model.rows.length === 0
                    ? <p className="text sm p-2 text-gray">No task events in the newest frames yet.</p>
                    : model.rows.map(row => (
                        <TimelineRow key={row.taskId} row={row} visibleWindow={visibleWindow} selected={row.taskId === selectedTaskId}
                            onSelect={() => onSelectTask(row.taskId === selectedTaskId ? null : row.taskId)}
                            isIncomplete={row.frameNumber != null && incompleteFrames.has(row.frameNumber)}/>
                    ))}
            </div>
            {selectedRow && (
                <div className="pipeline-timeline-detail text sm text-gray">
                    <span className="pipeline-timeline-detail-label">{selectedRow.label}</span> · {selectedRow.durationMs.toFixed(2)} ms
                    <div className="pipeline-timeline-detail-text">{selectedRow.description}</div>
                </div>
            )}
        </div>
    );
}
