const VIDEOS_PER_HOST = 4;

/**
 * Browsers open at most six connections per host name, and a playing video keeps one. Any further videos
 * freeze when their buffer runs out. Every `*.localhost` name reaches this computer and has its own six.
 */
export function spreadConnections(url: string, index: number): string {
    const group = Math.floor(index / VIDEOS_PER_HOST);
    const target = new URL(url);
    if (group === 0 || !['localhost', '127.0.0.1'].includes(target.hostname)) return url;
    target.hostname = `videos-${group}.localhost`;
    return target.href;
}
