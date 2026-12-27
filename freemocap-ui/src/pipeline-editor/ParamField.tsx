// One param row, made from the JSON Schema Tracker gives for the param (`params_schema`).
import {useEffect, useState} from 'react';
import SettingRow from '@/components/common/settings-layout/setting-row';
import SettingSelectInput from '@/components/common/settings-layout/setting-select-input';
import SettingToggleSwitch from '@/components/common/settings-layout/setting-toggle-switch';
import FloatInput from '@/components/ui-components/FloatInput';
import {type NodeType, numberFor, type ParamSchema} from './pipeline-model';

type Param = NodeType['params'][number];

const DEFAULT = '__default';

/** The schema without its `null` branch; a nullable param can also be left unset. */
function unwrap(schema: ParamSchema | undefined): ParamSchema {
    const branches = schema?.anyOf?.filter(branch => branch.type !== 'null');
    return branches?.length === 1 ? branches[0] : schema ?? {};
}

const shown = (value: unknown) => value === undefined || value === null ? '' : String(value);

function JsonInput({label, value, onChange}: {label: string; value: unknown; onChange: (value: unknown) => void}) {
    const [text, setText] = useState('');
    const [error, setError] = useState<string | null>(null);
    useEffect(() => {setText(value === undefined ? '' : JSON.stringify(value)); setError(null);}, [value]);
    return <span className="pe-json-input">
        <textarea aria-label={label} className="setting-text-input" rows={Math.min(6, Math.max(1, text.length / 32))}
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
    schema: ParamSchema | undefined;
    value: unknown;
    onChange: (value: unknown) => void;
    /** The values that a text param can have, for example the models of this computer. */
    choices?: {label: string; value: string}[];
}

export default function ParamField({param, schema, value, onChange, choices}: ParamFieldProps) {
    const inner = unwrap(schema);
    const fallback = param.required ? 'required' : `default ${JSON.stringify(param.default)}`;
    const label = `${param.name}${param.required ? ' *' : ''}${param.set_during_run ? ' ⏱' : ''}`;
    const info = {title: param.name, text: <>
        {param.description}
        <br/><small>{param.type}{param.range ? ` · ${param.range}` : ''} · {fallback}
            {param.set_during_run ? ' · can change during a run' : ''}{param.source ? ` · ${param.source}` : ''}</small>
    </>};
    let control;
    const listed = choices ?? (inner.enum?.every(item => typeof item === 'string') ? (inner.enum as string[]).map(item => ({label: item, value: item})) : undefined);
    if (listed) {
        const options = [{label: param.required ? 'choose…' : `default (${shown(param.default)})`, value: DEFAULT},
            ...listed];
        // A value of the file that is not a choice stays visible, so that opening a file changes nothing.
        if (value !== undefined && !listed.some(item => item.value === value)) options.push({label: `${shown(value)} (not available)`, value: shown(value)});
        control = <SettingSelectInput label={param.name} value={value === undefined ? DEFAULT : shown(value)} options={options}
            onChange={choice => onChange(choice === DEFAULT ? undefined : choice)}/>;
    } else if (inner.type === 'boolean') {
        control = <SettingToggleSwitch label={param.name} isToggled={Boolean(value ?? param.default)} onToggle={onChange}/>;
    } else if (inner.type === 'number' || inner.type === 'integer') {
        control = <FloatInput label={param.name} value={shown(value ?? param.default)} sensitivity={inner.type === 'integer' ? 0.2 : 0.01}
            onChange={text => {
                const number = numberFor(inner, text);
                if (!text.trim()) onChange(undefined);
                else if (number !== undefined) onChange(number);
            }}/>;
    } else if (inner.type === 'string') {
        control = <input aria-label={param.name} className="setting-text-input" placeholder={fallback}
            value={shown(value)} onChange={event => onChange(event.target.value === '' ? undefined : event.target.value)}/>;
    } else {
        control = <JsonInput label={param.name} value={value} onChange={onChange}/>;
    }
    return <SettingRow label={label} info={info} control={<span className="pe-param-control">
        {control}
        {value !== undefined && <button type="button" className="pe-reset" title="Remove the value, so Tracker's default applies"
            aria-label={`Reset ${param.name}`} onClick={() => onChange(undefined)}>×</button>}
    </span>}/>;
}
