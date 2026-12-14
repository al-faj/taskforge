const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');

const updates = {
    'tar': ['7.5.21', '7.5.22', '8.0.2'],
    'markdown-it': ['13.0.2', '14.3.3'],
    'http-proxy-middleware': ['3.0.7', '3.0.11'],
    'ws': ['8.21.1', '8.23.1'],
    'brace-expansion': ['5.0.9', '5.0.12'],
    'undici': ['6.28.0', '6.29.1'],
    'vue-i18n': ['11.4.14', '11.4.19'],
    '@intlify/core-base': ['11.4.14', '11.4.19'],
    '@intlify/shared': ['11.4.14', '11.4.19'],
    '@intlify/message-compiler': ['11.4.14', '11.4.19'],
    '@intlify/devtools-types': ['11.4.14', '11.4.19']
};

const npm = '/usr/local/lib/node_modules/npm/bin/npm-cli.js';
const staging = '/tmp/taskforge-package-patches';

const roots = [
    '/usr/local/lib/node_modules',
    '/usr/lib/node_modules'
];

const targets = [];

function walk(dir) {
    if (!fs.existsSync(dir)) return;

    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const p = path.join(dir, entry.name);

        if (entry.isDirectory()) {
            walk(p);
        } else if (entry.name === 'package.json' && entry.isFile()) {
            let pkg;

            try {
                pkg = JSON.parse(fs.readFileSync(p, 'utf8'));
            } catch {
                continue;
            }

            const versions = updates[pkg.name];

            if (versions && versions.slice(0, -1).includes(pkg.version)) {
                targets.push({
                    name: pkg.name,
                    old: pkg.version,
                    next: versions.at(-1),
                    dir: path.dirname(p)
                });
            }
        }
    }
}

roots.forEach(walk);

assert(targets.length > 0);

const downloaded = new Map();

// Download all replacements before modifying npm itself.
for (const target of targets) {
    const key = `${target.name}@${target.next}`;

    if (downloaded.has(key)) continue;

    const dest = path.join(
        staging,
        target.name.replace(/[^a-zA-Z0-9-]/g, '_')
    );

    fs.mkdirSync(dest, { recursive: true });

    execFileSync(process.execPath, [
        npm, 'install',
        '--prefix', dest,
        '--registry=https://registry.npmjs.org/',
        '--ignore-scripts',
        '--install-strategy=nested',
        '--omit=dev',
        '--no-audit',
        '--no-fund',
        '--save-exact',
        key
    ], { stdio: 'inherit' });

    const source = path.join(dest, 'node_modules', target.name);

    assert.equal(
        JSON.parse(fs.readFileSync(path.join(source, 'package.json'))).version,
        target.next
    );

    downloaded.set(key, source);
}

for (const target of targets) {
    assert.equal(fs.realpathSync(target.dir), target.dir);

    const source = downloaded.get(`${target.name}@${target.next}`);

    fs.rmSync(target.dir, { recursive: true });
    fs.cpSync(source, target.dir, { recursive: true });

    assert.equal(
        JSON.parse(fs.readFileSync(
            path.join(target.dir, 'package.json')
        )).version,
        target.next
    );

    console.log(
        `PATCHED: ${target.name} ${target.old} -> ${target.next}`
    );
}

fs.rmSync(staging, { recursive: true, force: true });
fs.rmSync('/root/.npm', { recursive: true, force: true });

console.log('PASS: Candidate dependency replacements');
