#!/usr/bin/env node
import { execFileSync } from 'node:child_process';
import { resolve } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import {
	baseline,
	capture,
	checkRegistry,
	confirmTargets,
	git,
	plan,
	root,
} from './release-plan.mjs';

const args = process.argv.slice(2);
if (args.length && args[0] !== '--publish')
	throw Error('A shared release version is prohibited. Run npm run release to preview.');
const head = git('rev-parse', 'HEAD');
const base = baseline();
const targets = plan(base);
console.log('Base', base, 'commit', head);
console.table(targets.map(({ name, from, version, reason }) => ({ name, from, version, reason })));
if (!args.length) process.exit(0);
confirmTargets(args, head, targets);

const run = (cmd, ...argv) => execFileSync(cmd, argv, { cwd: root, stdio: 'inherit' });
const tag = 'sdk-release-' + head;
function checkSource() {
	if (
		git('branch', '--show-current') !== 'main' ||
		git('status', '--porcelain') ||
		git('rev-parse', 'HEAD') !== head ||
		git('ls-remote', 'origin', 'refs/heads/main').split('\t')[0] !== head
	)
		throw Error('Release from clean, current main.');
	if (!git('ls-remote', 'origin', 'refs/tags/' + base)) throw Error('Missing remote baseline.');
	if (git('ls-remote', 'origin', 'refs/tags/' + tag)) throw Error('Release already tagged.');
}
function lookup(name) {
	try {
		return JSON.parse(capture('npm', 'view', name, '--json', '--prefer-online'));
	} catch (error) {
		if (error.stdout && JSON.parse(error.stdout).error?.code === 'E404') return null;
		throw error;
	}
}
function pending(pkg) {
	const info = lookup(pkg.name);
	if (!info && pkg.from === null) return true;
	if (info?.versions?.includes(pkg.version)) {
		checkRegistry(pkg, info, head);
		return false;
	}
	if (
		!info ||
		!Array.isArray(info.versions) ||
		info['dist-tags']?.latest !== pkg.from ||
		info.version !== pkg.from
	)
		throw Error('Unexpected registry baseline for ' + pkg.name);
	return true;
}
checkSource();
if (capture('npm', 'whoami') !== 'aquarianmetals') throw Error('Unexpected npm account.');
run('npm', 'run', 'verify');
checkSource();
const missing = targets.filter(pending);
for (const pkg of missing) {
	checkSource();
	if (!pending(pkg)) continue;
	execFileSync('npm', ['publish', '--access', 'public', '--tag', 'latest', '--ignore-scripts'], {
		cwd: resolve(root, pkg.workspace),
		stdio: 'inherit',
	});
}
for (const pkg of targets) {
	let info = lookup(pkg.name);
	for (let i = 0; i < 60 && (!info || info.version === pkg.from); i++) {
		await wait(10000);
		info = lookup(pkg.name);
	}
	if (!info) throw Error('Still waiting for ' + pkg.name);
	checkRegistry(pkg, info, head);
}
checkSource();
if (!git('tag', '-l', tag)) run('git', 'tag', '-a', tag, '-m', tag, head);
if (git('rev-list', '-n', '1', tag) !== head) throw Error('Unexpected release tag.');
run('npm', 'run', 'verify');
checkSource();
run('git', 'push', 'origin', 'refs/tags/' + tag);
