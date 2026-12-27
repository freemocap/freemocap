import type {TaskMeasure} from '@/services/server/transport/message-contract';

/** The last value, with as many digits as say something. */
export function measureText({values, unit}: TaskMeasure): string {
    const last = values[values.length - 1];
    return `${last.toFixed(last < 10 ? 2 : 1)} ${unit}`;
}
