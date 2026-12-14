#!/usr/bin/env node
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';

const root = fileURLToPath(new URL('../', import.meta.url));
const read = (file) => JSON.parse(readFileSync(resolve(root, file), 'utf8'));
const capture = (cmd, ...args) => execFileSync(cmd, args, { cwd: root, encoding: 'utf8' }).trim();
const run = (cmd, ...args) => execFileSync(cmd, args, { cwd: root, stdio: 'inherit' });
const git = (...args) => capture('git', ...args);
const version = process.argv[2];
if (!/^\d+\.\d+\.\d+$/.test(version ?? '')) throw new Error('Expected a release version.');
const tag = 'v' + version;
const head = git('rev-parse', 'HEAD');

function publishedVersions(name) {
	try {
		return JSON.parse(capture('npm', 'view', name, 'versions', '--json', '--prefer-online'));
	} catch (error) {
		if (error.stdout && JSON.parse(error.stdout).error?.code === 'E404') return [];
		throw error;
	}
}

function checkSource() {
	if (git('branch', '--show-current') !== 'main' || git('status', '--porcelain')) {
		throw new Error('Release from clean main.');
	}
	if (
		git('rev-parse', 'HEAD') !== head ||
		git('ls-remote', 'origin', 'refs/heads/main').split('\t')[0] !== head
	) {
		throw new Error('Local and remote main must match the verified commit.');
	}
}

checkSource();
if (git('tag', '-l', tag) || git('ls-remote', 'origin', 'refs/tags/' + tag)) {
	throw new Error('Release tag already exists.');
}
const previous = git('describe', '--tags', '--match', 'v[0-9]*', '--abbrev=0');
const changed = new Set(git('diff', '--name-only', previous, head, '--', 'packages').split('\n'));
const targets = [];
for (const workspace of read('package.json').workspaces) {
	const path = workspace + '/package.json';
	const pkg = read(path);
	if (!workspace.startsWith('packages/') || pkg.private || !changed.has(path)) continue;
	const old = git('ls-tree', '--name-only', previous, '--', path);
	if (old && JSON.parse(git('show', previous + ':' + path)).version === pkg.version) continue;
	if (pkg.version !== version) throw new Error('Unexpected version for ' + pkg.name);
	targets.push({ workspace, name: pkg.name });
}
if (!targets.length) throw new Error('No version changes to publish.');
console.log(
	'Release packages:',
	targets.map(({ name }) => name),
);
capture('npm', 'whoami');
run('npm', 'run', 'verify');
checkSource();
for (const { workspace, name } of targets) {
	const published = publishedVersions(name);
	if (!published.includes(version)) {
		execFileSync('npm', ['publish', '--access', 'public', '--tag', 'latest', '--ignore-scripts'], {
			cwd: resolve(root, workspace),
			stdio: 'inherit',
		});
	}
	const info = JSON.parse(
		capture('npm', 'view', name + '@' + version, '--json', '--prefer-online'),
	);
	if (info.gitHead !== head || info['dist-tags'].latest !== version) {
		throw new Error('Check the registry version and source for ' + name);
	}
}
checkSource();
run('git', 'tag', '-a', tag, '-m', tag, head);
run('npm', 'run', 'verify');
checkSource();
run('git', 'push', 'origin', 'refs/tags/' + tag);
