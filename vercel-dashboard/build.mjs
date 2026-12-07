import { copyFile, mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const source = new URL('../data/', import.meta.url);
const output = new URL('./.vercel/output/', import.meta.url);
const publicFiles = new URL('static/', output);
const functions = new URL('functions/', output);
const api = new URL('api/', functions);
const telemetry = new URL('telemetry.func/', api);
const assets = [
    [new URL('script.js', source), 'script.js'],
    [new URL('styles.css', source), 'styles.css'],
    [new URL('./connection.js', import.meta.url), 'connection.js'],
];

await Promise.all([
    mkdir(publicFiles, { recursive: true }),
    mkdir(telemetry, { recursive: true }),
]);
// Remove the LAN connection dialog stylesheet from earlier dashboard builds.
await rm(new URL('connection.css', publicFiles), { force: true });
for (const [directory, allowedFiles] of [
    [output, ['static', 'functions', 'config.json']],
    [publicFiles, ['index.html', ...assets.map(([, name]) => name)]],
    [functions, ['api']],
    [api, ['telemetry.func']],
    [telemetry, ['index.cjs', '.vc-config.json']],
]) {
    const unexpected = (await readdir(directory)).filter(name => !allowedFiles.includes(name));
    if (unexpected.length) {
        throw new Error(`Unexpected files in ${directory.pathname}: ${unexpected.join(', ')}`);
    }
}

const html = await readFile(new URL('index.html', source), 'utf8');
const scriptTag = '<script src="script.js"></script>';
if (!html.includes(scriptTag)) {
    throw new Error('Could not find the dashboard script in data/index.html.');
}

const dashboard = html
    .replace(/^[ \t]*<!-- ESP_ONLY_START -->\r?\n[\s\S]*?^[ \t]*<!-- ESP_ONLY_END -->\r?\n/gm, '')
    .replace(scriptTag, `<script src="connection.js"></script>\n  ${scriptTag}`);
if (dashboard.includes('<!-- ESP_ONLY_')) {
    throw new Error('Unmatched ESP-only markup in data/index.html.');
}

await Promise.all([
    ...assets.map(([file, name]) => copyFile(file, new URL(name, publicFiles))),
    writeFile(new URL('index.html', publicFiles), dashboard),
    writeFile(new URL('config.json', output), '{"version":3}\n'),
    writeFile(new URL('.vc-config.json', telemetry), JSON.stringify({
        runtime: 'nodejs24.x',
        launcherType: 'Nodejs',
        handler: 'index.cjs',
        regions: ['sin1'],
        maxDuration: 10,
        supportsResponseStreaming: true,
    })),
    build({
        entryPoints: [fileURLToPath(new URL('./telemetry.mjs', import.meta.url))],
        outfile: fileURLToPath(new URL('index.cjs', telemetry)),
        bundle: true,
        platform: 'node',
        format: 'cjs',
        target: 'node24',
    }),
]);

console.log('Vercel dashboard ready in vercel-dashboard/.vercel/output/');
