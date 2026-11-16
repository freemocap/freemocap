import {memo} from 'react';
import clsx from 'clsx';
import {Handle, type NodeProps, Position} from '@xyflow/react';
import {ROWS} from '@/components/processing-graph/stage-layout';
import {type CardNode, type CardPort, NEW_OUTPUT, portColour} from './flow-graph';
import {NODE_WIDTH} from './graph-layout';

function PortRow({port, side}: {port: CardPort; side: 'in' | 'out'}) {
    const isNew = port.name === NEW_OUTPUT;
    return <div className={clsx('pg-port', side)} style={{height: ROWS.port}}>
        <span className="pg-port-name">
            {isNew ? <em className="pe-new-output">add output</em> : port.name}
            {!isNew && <small>{port.portType}{port.required ? '' : side === 'in' ? ' · optional' : ''}</small>}
        </span>
        <Handle id={port.name} type={side === 'in' ? 'target' : 'source'} position={side === 'in' ? Position.Left : Position.Right}
            className="pg-socket pe-socket" style={{background: portColour(port.portType)}}/>
    </div>;
}

/** One card: the house processing-graph node, with outputs above inputs. */
function NodeCard({data, selected}: NodeProps<CardNode>) {
    const failed = data.broken || data.problems.length > 0;
    return <div className={clsx('pg-node pe-node', failed && 'failed', selected && 'focused')} style={{width: NODE_WIDTH}}
        title={[...data.problems.map(problem => problem.message), data.description].filter(Boolean).join('\n\n') || undefined}>
        <div className={clsx('pg-node-head', data.kind)} style={{height: ROWS.head}}>
            <span className="pg-node-title">{data.title}<small>{data.broken ? `${data.subtitle} · unknown type` : data.subtitle}</small></span>
            {data.live && <span className="pe-live" title="Some params of this node can change during a run">⏱</span>}
        </div>
        {data.detail && <div className="pe-detail" style={{height: ROWS.port}} title={data.detail}>{data.detail}</div>}
        <div style={{padding: `${ROWS.portsPad}px 0`}}>
            {data.outputs.map(port => <PortRow key={port.name} port={port} side="out"/>)}
            {data.inputs.map(port => <PortRow key={port.name} port={port} side="in"/>)}
        </div>
    </div>;
}

export default memo(NodeCard);
