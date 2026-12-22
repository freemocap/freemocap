import {type KeyboardEvent, useId, useRef} from 'react';
import type {PipelineName, PipelineOption} from '@/types/pipeline-selection';

const SYMBOLS = {
    needsDownload: {icon: 'download-icon', text: 'Needs a download'},
    experimental: {icon: 'warning-icon', text: 'Experimental: for tests, not for recordings that matter'},
};
const KEYS = ['needsDownload', 'experimental'] as const;

function Label({option}: {option: PipelineOption}) {
    return <>
        <span className="pipeline-select-name">{option.label}</span>
        {KEYS.filter(key => option[key]).map(key => <span key={key} role="img" title={SYMBOLS[key].text}
            aria-label={SYMBOLS[key].text} className={`icon icon-size-20 ${SYMBOLS[key].icon}`}/>)}
    </>;
}

/** The menu of the pipelines. A native select cannot show the symbols beside its options. */
export default function PipelineSelect({value, options, onChange}: {
    value: PipelineName; options: PipelineOption[]; onChange: (value: PipelineName) => void;
}) {
    const id = useId();
    const list = useRef<HTMLDivElement>(null);
    const selected = options.find(option => option.value === value);
    const legend = KEYS.filter(key => options.some(option => option[key]));

    const moveFocus = (event: KeyboardEvent) => {
        // The browser closes the list; without this, the settings window would close with it.
        if (event.key === 'Escape') event.stopPropagation();
        const items = [...list.current!.querySelectorAll<HTMLElement>('[role=option]')];
        const at = items.indexOf(document.activeElement as HTMLElement);
        const next = {ArrowDown: at + 1, ArrowUp: at - 1, Home: 0, End: items.length - 1}[event.key];
        if (next === undefined) return;
        event.preventDefault();
        items[Math.min(Math.max(next, 0), items.length - 1)].focus();
    };

    return <span className="setting-select-input pipeline-select">
        <button type="button" className="pipeline-select-button" aria-label={`Pipeline: ${selected?.label ?? value}`}
            aria-haspopup="listbox" popoverTarget={id}
            onKeyDown={event => {
                if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
                event.preventDefault();
                list.current!.showPopover();
            }}>
            {selected ? <Label option={selected}/> : value}
        </button>
        <div ref={list} id={id} popover="auto" className="pipeline-select-list" onKeyDown={moveFocus}
            onToggle={event => {
                if (event.newState === 'open') list.current!.querySelector<HTMLElement>('[aria-selected=true]')?.focus();
            }}>
            <div role="listbox" aria-label="Pipeline">
                {options.map(option => <button key={option.value} type="button" role="option" aria-selected={option.value === value}
                    onClick={() => {
                        list.current!.hidePopover();
                        onChange(option.value);
                    }}><Label option={option}/></button>)}
            </div>
            {legend.length > 0 && <p className="pipeline-select-legend">
                {legend.map(key => <span key={key}><span aria-hidden="true" className={`icon icon-size-20 ${SYMBOLS[key].icon}`}/>{SYMBOLS[key].text}</span>)}
            </p>}
        </div>
    </span>;
}
