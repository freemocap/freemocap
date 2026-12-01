// src/services/server/server-helpers/log-store.ts

import {z} from 'zod';

// Python sends unsigned integer IDs. JSON storage uses decimal text above the
// safe integer limit so distinct threads never share a rounded JS number.
const maxThreadId = (1n << 64n) - 1n;
const uint64 = z.bigint().min(0n).max(maxThreadId);
const safeNumber = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);
const canonicalThreadId = (value: bigint): number | string =>
    value <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(value) : value.toString();

const wireThreadId = z.union([safeNumber, uint64.transform(canonicalThreadId)]);
const storedThreadId = z.union([
    wireThreadId,
    z.string().max(20).regex(/^(0|[1-9][0-9]*)$/)
        .transform(value => BigInt(value)).pipe(uint64).transform(canonicalThreadId),
]);

export const LogRecordSchema = z.object({
    name: z.string(),
    msg: z.string().nullable().default(""),
    args: z.array(z.any()),
    levelname: z.string(),
    levelno: z.number(),
    pathname: z.string(),
    filename: z.string(),
    module: z.string(),
    exc_info: z.string().nullable().default(null),
    exc_text: z.string().nullable().default(null),
    stack_info: z.string().nullable().default(null),
    lineno: z.number(),
    funcName: z.string(),
    created: z.number(),
    msecs: z.number(),
    relativeCreated: z.number(),
    thread: storedThreadId,
    threadName: z.string(),
    processName: z.string(),
    process: z.number(),
    delta_t: z.string(),
    message: z.string(),
    asctime: z.string(),
    formatted_message: z.string(),
    type: z.string(),
    // 'ui' for browser console logs, 'server' (default) for backend logs
    source: z.string().optional().default('server'),
});

export const WireLogRecordSchema = LogRecordSchema.extend({thread: wireThreadId});

export type LogRecord = z.infer<typeof LogRecordSchema>;
