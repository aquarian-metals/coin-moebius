import { execFileSync } from 'node:child_process';
import { readFileSync, existsSync } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';
import { resolve } from 'node:path';

export const root = resolve(import.meta.dirname, '..');
export const read = (file) => JSON.parse(readFileSync(resolve(root, file), 'utf8'));
export const capture = (cmd, ...args) =>
	execFileSync(cmd, args, { cwd: root, encoding: 'utf8' }).trim();
export const git = (...args) => capture('git', ...args);
export const baseline = () =>
	git(
		'describe',
		'--first-parent',
		'--tags',
		'--abbrev=0',
		'--match',
		'sdk-release-*',
		'--match',
		'v4.7.0',
	);

function nextVersions(from) {
	const [major, minor, patch] = from.split('.').map(Number);
	return [
		major + '.' + minor + '.' + (patch + 1),
		major + '.' + (minor + 1) + '.0',
		major + 1 + '.0.0',
	];
}

export function validate(packages, entries) {
	const selected = new Map();
	for (const entry of entries) {
		if (selected.has(entry.name) || typeof entry.reason !== 'string' || !entry.reason.trim())
			throw Error('Missing reason or duplicate entry for ' + entry.name);
		selected.set(entry.name, entry);
	}
	const changes = packages.filter((p) => p.from !== p.version);
	if (
		changes.length > 1 &&
		changes.length === packages.length &&
		new Set(changes.map((p) => p.version)).size === 1
	)
		throw Error('Blanket version change blocked.');
	const targets = [];
	for (const pkg of changes) {
		const { name, from, version, source, metadata } = pkg;
		const entry = selected.get(name);
		if (!entry || entry.from !== from || entry.to !== version)
			throw Error('Missing or stale release entry for ' + name);
		if (!source && !metadata) throw Error('No change to publish for ' + name);
		if (from === null) {
			if (!source || !/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.test(version))
				throw Error('Invalid first release for ' + name);
		} else {
			const versions = nextVersions(from);
			if (!versions.includes(version)) throw Error('Invalid version step for ' + name);
			if (!source && version !== versions[0])
				throw Error('Metadata-only changes require a patch for ' + name);
		}
		selected.delete(name);
		targets.push({ ...pkg, reason: entry.reason });
	}
	if (selected.size)
		throw Error('Unknown, private or unchanged package ' + [...selected.keys()].join(', '));
	return targets;
}

export function confirmTargets(args, head, targets) {
	const exact = ['--publish', head, ...targets.map((p) => p.name + '@' + p.version)];
	if (!targets.length || !isDeepStrictEqual(args, exact))
		throw Error('Expected the exact reviewed commit and package list.');
}

export function checkRegistry(pkg, info, head) {
	if (
		info.version !== pkg.version ||
		info.gitHead !== head ||
		info['dist-tags']?.latest !== pkg.version
	)
		throw Error('Unexpected registry version or commit for ' + pkg.name);
	return true;
}

function metadata(pkg) {
	const copy = { ...pkg };
	for (const key of ['version', 'devDependencies', 'scripts']) delete copy[key];
	return copy;
}

export function workspaces() {
	return read('package.json')
		.workspaces.filter((w) => w.startsWith('packages/'))
		.map((workspace) => ({ workspace, ...read(workspace + '/package.json') }))
		.filter((pkg) => !pkg.private);
}

export function plan(base = baseline(), proposed = false) {
	const file = 'release-plan.json';
	const previousFile = git('ls-tree', '--name-only', base, '--', file);
	const previous = previousFile ? JSON.parse(git('show', base + ':' + file)) : null;
	const current = existsSync(resolve(root, file)) ? read(file) : null;
	const active = !isDeepStrictEqual(previous, current);
	if (active && (current?.base !== base || !Array.isArray(current.packages)))
		throw Error('Expected a package plan based on ' + base);
	const entries = active ? current.packages : [];
	const lock = read('package-lock.json');
	const packages = workspaces().map((pkg) => {
		const { workspace, name } = pkg;
		const path = workspace + '/package.json';
		const old = git('ls-tree', '--name-only', base, '--', path)
			? JSON.parse(git('show', base + ':' + path))
			: null;
		if (old && old.name !== name) throw Error('Package identity changed in ' + path);
		const from = old && !old.private ? old.version : null;
		const entry = entries.find((e) => e.name === name);
		const version = proposed && entry ? entry.to : pkg.version;
		if (proposed && entry && pkg.version !== from && pkg.version !== version && from !== null)
			throw Error('Unexpected working version for ' + name);
		if (!proposed && lock.packages[workspace]?.version !== version)
			throw Error('Lockfile mismatch for ' + name);
		const source = !!git('diff', '--name-only', base, '--', workspace + '/src');
		return {
			workspace,
			name,
			from,
			version,
			source,
			metadata: !old || !isDeepStrictEqual(metadata(old), metadata(pkg)),
		};
	});
	return validate(packages, entries);
}
