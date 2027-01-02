#!/usr/bin/env node
/*
 * Makes archives of dist_postral that run on a computer without this
 * repository and without Node.js: dist_packages/postral-linux-x64.tar.gz and
 * postral-win-x64.zip. Run tools/build-dist-postral.sh before.
 *
 *   node tools/package-postral.js [linux-x64] [win-x64]
 *
 * The modules come from node_modules, because some UBS packages are not on npm.
 * Only what main.js needs is copied. Modules with programs for the other system
 * are downloaded with the checksums of package-lock.json.
 */
const { execFileSync } = require('child_process');
const { createHash } = require('crypto');
const fs = require('fs');
const { builtinModules } = require('module');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const SOURCE = path.join(ROOT, 'dist_postral');
const OUTPUT = path.join(ROOT, 'dist_packages');
const CACHE = path.join(OUTPUT, '.cache');

// Checksums from https://nodejs.org/dist/v<version>/SHASUMS256.txt
const NODE_VERSION = '22.24.0';
const PLATFORMS = {
    'linux-x64': {
        os: 'linux',
        cpu: 'x64',
        programs: ['postral-supervisor', 'engine5'],
        node: `node-v${NODE_VERSION}-linux-x64.tar.xz`,
        nodeSha256:
            'd97f6cf3dcda8aac8401ffc168b0e6b6debb387a10816752e40e4bc88de33fa2',
    },
    'win-x64': {
        os: 'win32',
        cpu: 'x64',
        programs: ['postral-supervisor.exe', 'engine5.exe'],
        node: 'win-x64/node.exe',
        nodeSha256:
            'f691be7921d1e32d13307f3ed4ef16958d2ea36b69586c5a51043cbd220ca825',
    },
};

/** Loaded by name at run time, so they are not visible in main.js. */
const HIDDEN_MODULES = ['mysql2'];

const readJson = (file) => JSON.parse(fs.readFileSync(file, 'utf8'));
const lock = readJson(path.join(ROOT, 'package-lock.json')).packages;

function importedBy(file) {
    const code = fs.readFileSync(file, 'utf8');
    const names = [
        ...code.matchAll(/(?:require|import)\(["']([^"'./][^"']*)["']\)/g),
        ...code.matchAll(/\bfrom\s*["']([^"'./][^"']*)["']/g),
    ]
        .map((match) => match[1])
        .filter((name) => !name.startsWith('node:'))
        .filter((name) => !builtinModules.includes(name))
        .map((name) => name.split('/', name.startsWith('@') ? 2 : 1).join('/'));
    return [...new Set(names)];
}

/** UBS packages do not declare everything they import, so their code counts. */
function importedByPackage(folder) {
    return fs
        .readdirSync(folder, { recursive: true })
        .filter((file) => file.endsWith('.js') && !/node_modules/.test(file))
        .flatMap((file) => importedBy(path.join(folder, file)));
}

/** The folder Node would load the package from, or undefined. */
function findPackage(name, from) {
    for (let folder = from; ; folder = path.dirname(folder)) {
        const found = path.join(folder, 'node_modules', name);
        if (fs.existsSync(path.join(found, 'package.json'))) return found;
        if (folder === ROOT) return undefined;
    }
}

const allows = (list, value) =>
    !list || (list.includes(value) && !list.includes(`!${value}`));
// The Linux package is for the usual distributions, which use glibc.
const fits = (info, { os, cpu }) =>
    allows(info.os, os) && allows(info.cpu, cpu) && allows(info.libc, 'glibc');

/** Returns the folders to copy and the packages to download. */
function collectModules(platform) {
    const folders = new Set();
    const downloads = new Map();
    const queue = [
        ...importedBy(path.join(SOURCE, 'main.js')),
        ...HIDDEN_MODULES,
    ].map((name) => [name, ROOT, 'main.js', false]);
    while (queue.length) {
        const [name, from, parent, optional] = queue.pop();
        if (name.startsWith('@types/')) continue;
        const folder = findPackage(name, from);
        if (!folder) {
            const entry = lock[`node_modules/${name}`];
            if (entry?.os && fits(entry, platform)) downloads.set(name, entry);
            else if (!optional)
                throw new Error(`${name} is missing (${parent})`);
            else if (
                !entry &&
                name.includes(`${platform.os}-${platform.cpu}`)
            ) {
                throw new Error(`${name} is not in package-lock.json`);
            }
            continue;
        }
        const info = readJson(path.join(folder, 'package.json'));
        if (folders.has(folder) || !fits(info, platform)) continue;
        folders.add(folder);
        const add = (names, isOptional) => {
            for (const child of Object.keys(names ?? {})) {
                const isOptionalPeer =
                    names === info.peerDependencies &&
                    info.peerDependenciesMeta?.[child]?.optional;
                if (!isOptionalPeer)
                    queue.push([child, folder, name, isOptional]);
            }
        };
        const required = { ...info.dependencies };
        for (const child of Object.keys(info.optionalDependencies ?? {})) {
            delete required[child];
        }
        add(required, false);
        add(info.optionalDependencies, true);
        add(info.peerDependencies, false);
        if (name.startsWith('@ubs-platform/')) {
            for (const child of importedByPackage(folder)) {
                queue.push([child, folder, name, false]);
            }
        }
    }
    return { folders, downloads };
}

async function download(url, file, algorithm, checksum, encoding) {
    const target = path.join(CACHE, file);
    const matches = (data) =>
        createHash(algorithm).update(data).digest(encoding) === checksum;
    if (fs.existsSync(target) && matches(fs.readFileSync(target)))
        return target;
    console.log(`Downloading ${url}`);
    const response = await fetch(url);
    if (!response.ok) throw new Error(`${url}: ${response.status}`);
    const data = Buffer.from(await response.arrayBuffer());
    if (!matches(data)) throw new Error(`${url} has a wrong checksum`);
    fs.mkdirSync(CACHE, { recursive: true });
    fs.writeFileSync(target, data);
    return target;
}

function copyModule(folder, target, platform) {
    fs.cpSync(folder, target, {
        recursive: true,
        dereference: true,
        filter: (file) => {
            const inside = path.relative(folder, file);
            // Nested packages are copied on their own, if they are needed.
            if (inside.split(path.sep).includes('node_modules')) return false;
            if (/\.(map|[cm]?ts)$/.test(inside)) return false;
            const prebuilt = /^prebuilds[\\/]([^\\/]+)(.*)$/.exec(inside);
            if (!prebuilt) return true;
            return (
                prebuilt[1] === `${platform.os}-${platform.cpu}` &&
                !prebuilt[2].includes('musl')
            );
        },
    });
}

async function addNode(target, platform) {
    const file = await download(
        `https://nodejs.org/dist/v${NODE_VERSION}/${platform.node}`,
        `node-${NODE_VERSION}-${path.basename(platform.node)}`,
        'sha256',
        platform.nodeSha256,
        'hex',
    );
    if (platform.os === 'win32') {
        fs.copyFileSync(file, path.join(target, 'node.exe'));
        return;
    }
    const folder = path.basename(platform.node, '.tar.xz');
    execFileSync('tar', [
        '-xJf',
        file,
        '-C',
        target,
        '--strip-components=2',
        `${folder}/bin/node`,
    ]);
}

async function makePackage(name) {
    const platform = PLATFORMS[name];
    const work = path.join(OUTPUT, name);
    const target = path.join(work, 'postral');
    fs.rmSync(work, { recursive: true, force: true });
    fs.mkdirSync(target, { recursive: true });

    // By name: dist_postral also has the settings and logs of a developer.
    for (const file of ['main.js', 'public', ...platform.programs]) {
        fs.cpSync(path.join(SOURCE, file), path.join(target, file), {
            recursive: true,
        });
    }
    fs.copyFileSync(
        path.join(ROOT, 'apps/payment/postral.env.example'),
        path.join(target, 'postral.env.example'),
    );
    await addNode(target, platform);

    const { folders, downloads } = collectModules(platform);
    for (const folder of folders) {
        copyModule(
            folder,
            path.join(target, path.relative(ROOT, folder)),
            platform,
        );
    }
    for (const [module, entry] of downloads) {
        const [algorithm, checksum] = entry.integrity.split(/-(.*)/);
        const file = await download(
            entry.resolved,
            path.basename(entry.resolved),
            algorithm,
            checksum,
            'base64',
        );
        const folder = path.join(target, 'node_modules', module);
        fs.mkdirSync(folder, { recursive: true });
        execFileSync('tar', [
            '-xzf',
            file,
            '-C',
            folder,
            '--strip-components=1',
        ]);
    }

    const isWindows = platform.os === 'win32';
    const archive = path.join(
        OUTPUT,
        `postral-${name}${isWindows ? '.zip' : '.tar.gz'}`,
    );
    fs.rmSync(archive, { force: true });
    if (isWindows) {
        execFileSync('zip', ['-q', '-r', archive, 'postral'], { cwd: work });
    } else {
        execFileSync('tar', ['-czf', archive, '-C', work, 'postral']);
    }
    const size = (fs.statSync(archive).size / 1e6).toFixed(0);
    console.log(
        `${archive} (${size} MB, ${folders.size + downloads.size} modules)`,
    );
}

async function main() {
    const names = process.argv.slice(2);
    for (const name of names) {
        if (!PLATFORMS[name]) throw new Error(`Unknown platform: ${name}`);
    }
    if (!fs.existsSync(path.join(SOURCE, 'public/index.html'))) {
        throw new Error('Run tools/build-dist-postral.sh first');
    }
    await Promise.all(
        (names.length ? names : Object.keys(PLATFORMS)).map(makePackage),
    );
}

main().catch((error) => {
    console.error(String(error));
    process.exitCode = 1;
});
