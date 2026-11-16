// One param row, made from the JSON Schema Tracker gives for the param (`params_schema`).
import {useEffect, useState} from 'react';
import SettingRow from '@/components/common/settings-layout/setting-row';
import SettingSelectInput from '@/components/common/settings-layout/setting-select-input';
import SettingToggleSwitch from '@/components/common/settings-layout/setting-toggle-switch';
import FloatInput from '@/components/ui-components/FloatInput';
import type {NodeType} from './pipeline-model';

type Param = NodeType['params'][number];
interface Schema {type?: string; enum?: unknown[]; anyOf?: Schema[]; $ref?: string; items?: Schema}

const DEFAULT = '__default';

/** The schema without its `null` branch; a nullable param can also be left unset. */
function unwrap(schema: Schema | undefined): Schema {
    const branches = schema?.anyOf?.filter(branch => branch.type !== 'null');
    return branches?.length === 1 ? branches[0] : schema ?? {};
}

const shown = (value: unknown) => value === undefined || value === null ? '' : String(value);

function JsonInput({label, value, onChange}: {label: string; value: unknown; onChange: (value: unknown) => void}) {
    const [text, setText] = useState('');
    const [error, setError] = useState<string | null>(null);
    useEffect(() => {setText(value === undefined ? '' : JSON.stringify(value)); setError(null);}, [value]);
    return <span className="pe-json-input">
        <textarea aria-label={label} className="input-field text md br-1" rows={Math.min(6, Math.max(1, text.length / 32))}
            value={text} onChange={event => setText(event.target.value)}
            onBlur={() => {
                if (!text.trim()) {onChange(undefined); return;}
                try {onChange(JSON.parse(text)); setError(null);} catch {setError('not valid JSON');}
            }}/>
        {error && <span className="pe-field-error">{error}</span>}
    </span>;
}

interface ParamFieldProps {
    param: Param;
    schema: Schema | undefined;
    value: unknown;
    onChange: (value: unknown) => void;
    /** Choices to offer for a free-text param, for example the detector keys of this machine. */
    suggestions?: string[];
}

export default function ParamField({param, schema, value, onChange, suggestions}: ParamFieldProps) {
    const inner = unwrap(schema);
    const fallback = param.required ? 'required' : `default ${JSON.stringify(param.default)}`;
    const label = `${param.name}${param.required ? ' *' : ''}${param.set_during_run ? ' ⏱' : ''}`;
    const info = {title: param.name, text: <>
        {param.description}
        <br/><small>{param.type}{param.range ? ` · ${param.range}` : ''} · {fallback}
            {param.set_during_run ? ' · can change during a run' : ''}{param.source ? ` · ${param.source}` : ''}</small>
    </>};
    let control;
    if (inner.enum?.every(item => typeof item === 'string')) {
        const options = [{label: param.required ? 'choose…' : `default (${shown(param.default)})`, value: DEFAULT},
            ...(inner.enum as string[]).map(item => ({label: item, value: item}))];
        control = <SettingSelectInput label={param.name} value={typeof value === 'string' ? value : DEFAULT} options={options}
            onChange={choice => onChange(choice === DEFAULT ? undefined : choice)}/>;
    } else if (inner.type === 'boolean') {
        control = <SettingToggleSwitch label={param.name} isToggled={Boolean(value ?? param.default)} onToggle={onChange}/>;
    } else if (inner.type === 'number' || inner.type === 'integer') {
        control = <FloatInput label={param.name} value={shown(value ?? param.default)} sensitivity={inner.type === 'integer' ? 0.2 : 0.01}
            onChange={text => {
                const number = Number(text);
                if (!text.trim()) onChange(undefined);
                else if (Number.isFinite(number)) onChange(inner.type === 'integer' ? Math.round(number) : number);
            }}/>;
    } else if (inner.type === 'string') {
        const listId = suggestions ? `pe-suggest-${param.name}` : undefined;
        control = <>
            <input aria-label={param.name} className="input-field text md br-1" list={listId} placeholder={fallback}
                value={shown(value)} onChange={event => onChange(event.target.value === '' ? undefined : event.target.value)}/>
            {suggestions && <datalist id={listId}>{suggestions.map(item => <option key={item} value={item}/>)}</datalist>}
        </>;
    } else {
        control = <JsonInput label={param.name} value={value} onChange={onChange}/>;
    }
    return <SettingRow label={label} info={info} control={<span className="pe-param-control">
        {control}
        {value !== undefined && <button type="button" className="pe-reset" title="Remove the value, so Tracker's default applies"
            aria-label={`Reset ${param.name}`} onClick={() => onChange(undefined)}>×</button>}
    </span>}/>;
}
