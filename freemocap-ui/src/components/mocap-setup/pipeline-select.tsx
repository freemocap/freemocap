import {type KeyboardEvent, useId, useRef} from 'react';
import type {PipelineOption} from '@/types/pipeline-selection';

const SYMBOLS = {
    needsDownload: {icon: 'download-icon', text: 'Needs a download'},
    madeByUser: {icon: 'user-icon', text: 'Your pipeline'},
    experimental: {icon: 'warning-icon', text: 'Experimental: for tests, not for recordings that matter'},
};
const KEYS = ['needsDownload', 'madeByUser', 'experimental'] as const;

function Label({option}: {option: PipelineOption}) {
    return <>
        <span className="pipeline-select-name">{option.label}{option.problem && <small>{option.problem}</small>}</span>
        {KEYS.filter(key => option[key]).map(key => <span key={key} role="img" title={SYMBOLS[key].text}
            aria-label={SYMBOLS[key].text} className={`icon icon-size-20 ${SYMBOLS[key].icon}`}/>)}
    </>;
}

/** The menu of the pipelines. A native select cannot show the symbols beside its options. */
export default function PipelineSelect({value, options, onChange}: {
    value: string; options: PipelineOption[]; onChange: (value: string) => void;
}) {
    const id = useId();
    const button = useRef<HTMLButtonElement>(null);
    const list = useRef<HTMLDivElement>(null);
    const selected = options.find(option => option.value === value);
    const legend = KEYS.filter(key => options.some(option => option[key]));

    // Not CSS anchors: Electron 35 ignores the transforms around the button, and the graph view scales its cards.
    // The list follows the button until it closes, as in TooltipSurface.
    const follow = () => {
        const menu = list.current;
        if (!menu?.matches(':popover-open')) return;
        const box = button.current!.getBoundingClientRect();
        menu.style.minWidth = `${box.width}px`;
        const width = menu.offsetWidth, height = menu.offsetHeight;
        const above = box.bottom + 4 + height > innerHeight && box.top > innerHeight - box.bottom;
        menu.style.left = `${Math.max(8, Math.min(box.left, innerWidth - width - 8))}px`;
        menu.style.top = `${above ? box.top - 4 - height : box.bottom + 4}px`;
        requestAnimationFrame(follow);
    };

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
        <button ref={button} type="button" className="pipeline-select-button" aria-label={`Pipeline: ${selected?.label ?? value}`}
            aria-haspopup="listbox" popoverTarget={id}
            onKeyDown={event => {
                if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
                event.preventDefault();
                list.current!.showPopover();
            }}>
            {selected ? <Label option={{...selected, problem: null}}/> : value}
        </button>
        <div ref={list} id={id} popover="auto" className="pipeline-select-list" onKeyDown={moveFocus}
            onBeforeToggle={event => {
                // The list has no size before it opens; the frame callback still runs before the first paint.
                if (event.newState === 'open') requestAnimationFrame(follow);
            }}
            onToggle={event => {
                if (event.newState === 'open') list.current!.querySelector<HTMLElement>('[aria-selected=true]')?.focus({preventScroll: true});
            }}>
            <div role="listbox" aria-label="Pipeline">
                {options.map(option => <button key={option.value} type="button" role="option" aria-selected={option.value === value}
                    // Not `disabled`: the keyboard and a screen reader must reach the reason.
                    aria-disabled={option.problem !== null || undefined}
                    onClick={() => {
                        if (option.problem !== null) return;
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
