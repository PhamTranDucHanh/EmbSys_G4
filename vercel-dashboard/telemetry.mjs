import { timingSafeEqual } from 'node:crypto';
import { getCache } from '@vercel/functions';

const latestKey = 'yolo-uno:latest:v1';
const viewerKey = 'yolo-uno:viewer:v1';
const maximumBytes = 512;
const dayMs = 86400000;
const dailyWrites = 4000;
const slowInterval = 60000;

function authorized(request, token) {
    const actual = Buffer.from(request.headers.authorization || '');
    const expected = Buffer.from(`Bearer ${token}`);
    return actual.length === expected.length && timingSafeEqual(actual, expected);
}

async function readSample(request) {
    const mediaType = (request.headers['content-type'] || '').split(';')[0].trim().toLowerCase();
    if (mediaType !== 'application/json' || Number(request.headers['content-length']) > maximumBytes) {
        return null;
    }

    let body = request.body;
    if (body === undefined) {
        let bytes = 0;
        const chunks = [];
        for await (const chunk of request) {
            const buffer = Buffer.from(chunk);
            bytes += buffer.length;
            if (bytes > maximumBytes) return null;
            chunks.push(buffer);
        }
        body = Buffer.concat(chunks).toString('utf8');
    }
    if (Buffer.isBuffer(body)) body = body.toString('utf8');
    if (typeof body === 'string') {
        if (Buffer.byteLength(body) > maximumBytes) return null;
        try {
            body = JSON.parse(body);
        } catch {
            return null;
        }
    }

    if (!body || !Number.isFinite(body.temperature) || !Number.isFinite(body.humidity) ||
        !Number.isInteger(body.smokeValue) || body.smokeValue < 0 || body.smokeValue > 4095 ||
        ![0, 1, 2].includes(body.result)) {
        return null;
    }
    return {
        type: 'sensor_data',
        temperature: body.temperature,
        humidity: body.humidity,
        smokeValue: body.smokeValue,
        result: body.result,
        receivedAt: Date.now(),
    };
}

function json(response, status, data) {
    const body = JSON.stringify(data);
    response.statusCode = status;
    response.setHeader('Content-Type', 'application/json; charset=utf-8');
    response.setHeader('Content-Length', Buffer.byteLength(body));
    response.end(body);
}

export default async function telemetry(request, response) {
    response.setHeader('Cache-Control', 'no-store');
    try {
        const cache = getCache();
        if (request.method === 'GET') {
            const now = Date.now();
            const watching = new URL(request.url, 'https://embsys-g4.vercel.app').searchParams.has('watch');
            if (watching) {
                const until = await cache.get(viewerKey);
                if (!until || until - now <= 60000) {
                    await cache.set(viewerKey, now + 180000, { ttl: 180 });
                }
            } else {
                response.setHeader('Vercel-CDN-Cache-Control', 'public, s-maxage=4');
            }
            const record = await cache.get(latestKey);
            const sample = record?.sample ?? record;
            return json(response, 200, { sample: now - sample?.receivedAt < 95000 ? sample : null });
        }
        if (request.method !== 'POST') {
            response.setHeader('Allow', 'GET, POST');
            return json(response, 405, { error: 'Method not allowed' });
        }

        const token = process.env.VERCEL_TELEMETRY_TOKEN?.trim();
        if (!token) return json(response, 503, { error: 'Telemetry unavailable' });
        if (!authorized(request, token)) return json(response, 401, { error: 'Unauthorized' });

        const sample = await readSample(request);
        if (!sample) return json(response, 400, { error: 'Invalid sensor sample' });

        const [previous, watchUntil] = await Promise.all([cache.get(latestKey), cache.get(viewerKey)]);
        const day = Math.floor(sample.receivedAt / dayMs);
        const count = previous?.day === day ? previous.writes : 0;
        // Leave room for a background sample per minute for the rest of the UTC day.
        const reserve = Math.ceil(((day + 1) * dayMs - sample.receivedAt) / slowInterval);
        const intervalMs = count + 1 + reserve >= dailyWrites
            ? slowInterval
            : watchUntil > sample.receivedAt ? 5000 : 30000;
        if (count < dailyWrites) {
            await cache.set(latestKey, { sample, day, writes: count + 1 }, { ttl: 172800 });
        }
        if (request.headers['x-yolo-pacing'] === '1') {
            return json(response, 200, { intervalMs });
        }
        response.statusCode = 204;
        response.end();
    } catch (error) {
        console.error('[telemetry]', error.name);
        return json(response, 503, { error: 'Telemetry unavailable' });
    }
}
