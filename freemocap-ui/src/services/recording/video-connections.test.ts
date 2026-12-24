import assert from 'node:assert/strict';
import {test} from 'node:test';
import {spreadConnections} from './video-connections';

test('no local host name serves more than four videos, and other servers are left alone', () => {
    const url = 'http://localhost:53117/freemocap/recordings/a/videos/b.mp4?source=annotated';
    const urls = Array.from({length: 100}, (_, index) => new URL(spreadConnections(url, index)));
    const counts = new Map<string, number>();
    for (const {host} of urls) counts.set(host, (counts.get(host) ?? 0) + 1);
    assert.ok(Math.max(...counts.values()) <= 4);
    assert.ok(urls.every(({port, pathname, search}) => port === '53117' && pathname.endsWith('/b.mp4') && search === '?source=annotated'));
    assert.equal(spreadConnections(url, 0), url);
    assert.equal(spreadConnections('http://192.168.1.5:53117/b.mp4', 50), 'http://192.168.1.5:53117/b.mp4');
});
