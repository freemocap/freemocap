import dagre from '@dagrejs/dagre';
import {ROWS} from '@/components/processing-graph/stage-layout';

export const NODE_WIDTH = 250;
export const nodeHeight = (ports: number) => ROWS.head + ports * ROWS.port + 2 * ROWS.portsPad;

/** Left-to-right positions of every node [@reactFlowLayouting]. Pass only same-frame edges: `@prev` edges point backwards. */
export function layoutGraph(nodes: {id: string; ports: number}[], edges: {source: string; target: string}[]) {
    const graph = new dagre.graphlib.Graph();
    graph.setGraph({rankdir: 'LR', nodesep: 36, ranksep: 90, marginx: 40, marginy: 40});
    graph.setDefaultEdgeLabel(() => ({}));
    for (const node of nodes) graph.setNode(node.id, {width: NODE_WIDTH, height: nodeHeight(node.ports)});
    for (const edge of edges) if (graph.hasNode(edge.source) && graph.hasNode(edge.target)) graph.setEdge(edge.source, edge.target);
    dagre.layout(graph);
    return Object.fromEntries(nodes.map(node => {
        const {x, y, height} = graph.node(node.id);
        return [node.id, {x: x - NODE_WIDTH / 2, y: y - height / 2}];
    }));
}
