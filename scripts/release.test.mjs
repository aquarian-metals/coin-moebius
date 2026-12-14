import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, cpSync, readFileSync, writeFileSync, mkdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { root } from './release-plan.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { validate, confirmTargets, checkRegistry } from './release-plan.mjs';

const fixture = (name, to, source = true) => ({
	name,
	from: '4.7.0',
	version: to,
	source,
	metadata: !source,
	workspace: 'packages/' + name,
});
const core = fixture('core', '4.8.0');
const manual = fixture('manual', '4.7.1', false);
const stripe = fixture('stripe', '4.7.0');
const entries = (...packages) =>
	packages.map(({ name, from, version }) => ({
		name,
		from,
		to: version,
		reason: 'reviewed change for ' + name,
	}));

test('rejects the December blanket minor release even with a reason for each package', () => {
	const all = Array.from({ length: 18 }, (_, i) => ({
		...fixture('sdk-' + i, '4.7.0'),
		from: '4.6.0',
	}));
	assert.throws(() => validate(all, entries(...all)), /blanket/i);
});
test('rejects even one change without a matching plan', () => {
	assert.throws(() => validate([core, manual, stripe], entries(core)), /manual/);
});
test('selects a feature and a patch independently and leaves Stripe out', () => {
	assert.deepEqual(
		validate([core, manual, stripe], entries(manual, core)).map((p) => p.version),
		['4.8.0', '4.7.1'],
	);
});
test('metadata alone cannot trigger a minor release', () => {
	const bumped = { ...manual, version: '4.8.0' };
	assert.throws(() => validate([bumped, stripe], entries(bumped)), /patch/);
});
test('rejects version-only changes, missing reasons, repeats and unknown packages', () => {
	assert.throws(() => validate([{ ...core, source: false }, stripe], entries(core)), /no change/i);
	for (const plan of [
		[{ ...entries(core)[0], reason: ' ' }],
		entries(core, core),
		entries(core, manual),
		entries(core, stripe),
	]) {
		assert.throws(() => validate([core, stripe], plan));
	}
});
test('rejects stale, skipped and reversed versions', () => {
	for (const version of ['4.7.3', '4.6.0', '4.7.0', '4.8.1', 'garbage']) {
		const p = { ...core, version };
		assert.throws(() => validate([p, stripe], entries(p)));
	}
	assert.throws(() => validate([core, stripe], [{ ...entries(core)[0], from: '4.5.0' }]));
});
test('approval binds exact versions and commit, with no wildcard or extra package', () => {
	const targets = [core, manual];
	const exact = ['--publish', 'abc', 'core@4.8.0', 'manual@4.7.1'];
	for (const args of [
		['4.8.0'],
		['--publish', 'abc', '*'],
		exact.slice(0, 3),
		[...exact, 'stripe@4.7.0'],
		['--publish', 'def', ...exact.slice(2)],
	])
		assert.throws(() => confirmTargets(args, 'abc', targets));
	assert.doesNotThrow(() => confirmTargets(exact, 'abc', targets));
});
test('registry mismatch stops release and an exact resume skips published packages', () => {
	const info = { version: '4.8.0', gitHead: 'abc', 'dist-tags': { latest: '4.8.0' } };
	assert.equal(checkRegistry(core, info, 'abc'), true);
	assert.throws(() => checkRegistry(core, info, 'def'));
	assert.throws(() => checkRegistry(core, { ...info, 'dist-tags': { latest: '4.9.0' } }, 'abc'));
});

test('only the two reviewed packages reach the publisher', (t) => {
	const cwd = mkdtempSync(join(tmpdir(), 'sdk-release-test-'));
	t.after(() => rmSync(cwd, { recursive: true, force: true }));
	const env = { PATH: cwd + ':/usr/bin:/bin', HOME: cwd, GIT_CONFIG_NOSYSTEM: '1', TMPDIR: cwd };
	const run = (cmd, ...args) => execFileSync(cmd, args, { cwd, env, encoding: 'utf8' }).trim();
	const git = (...args) => run('git', ...args);
	const node = (...args) => run(process.execPath, ...args);
	const write = (file, data) => writeFileSync(join(cwd, file), JSON.stringify(data));
	const read = (file) => JSON.parse(readFileSync(join(cwd, file), 'utf8'));
	mkdirSync(join(cwd, 'scripts'));
	for (const file of [
		'release-plan.mjs',
		'release.mjs',
		'bump-version.mjs',
		'check-sync.mjs',
		'publish-all.sh',
	])
		cpSync(join(root, 'scripts', file), join(cwd, 'scripts', file));
	const names = ['core', 'manual', 'stripe'];
	write('package.json', { workspaces: names.map((n) => 'packages/' + n) });
	const packages = {};
	for (const name of names) {
		const dir = 'packages/' + name;
		mkdirSync(join(cwd, dir, 'src'), { recursive: true });
		write(dir + '/package.json', {
			name,
			version: '4.7.0',
			engines: { node: '>=22' },
			dependencies: { peer: '^4.7.0' },
		});
		write(dir + '/src/index.js', 'old');
		packages[dir] = { version: '4.7.0' };
	}
	write('package-lock.json', { packages });
	writeFileSync(
		join(cwd, 'npm'),
		`#!/bin/sh
case "$1" in
whoami) echo aquarianmetals;;
run) test "$2" = verify;;
view)
 version=4.7.0
 if test -f "$HOME/.git/$2";then version=$(cat "$HOME/.git/$2");fi
 if test "$3" = dist-tags.latest;then echo "$version";exit 0;fi
 echo "{\\"version\\":\\"$version\\",\\"versions\\":[\\"$version\\"],\\"dist-tags\\":{\\"latest\\":\\"$version\\"},\\"gitHead\\":\\"$(git rev-parse HEAD)\\"}";;
publish)
 name=$(basename "$PWD")
 echo "$name" >> "$HOME/.git/published"
 case "$name" in
 core) echo 4.8.0 > "$HOME/.git/core";;
 manual) echo 4.7.1 > "$HOME/.git/manual";;
 *) exit 2;;
 esac;;
*) exit 3;;
esac
`,
		{ mode: 0o755 },
	);
	git('init', '-q', '-b', 'main');
	git('config', 'user.email', 'theaquarian@aquarianmetals.com');
	git('config', 'user.name', 'Release test');
	git('init', '-q', '--bare', '.git/test.git');
	git('remote', 'add', 'origin', '.git/test.git');
	const commit = () => {
		git('add', '.');
		git('commit', '-qm', 'fixture');
	};
	commit();
	git('tag', 'v4.7.0');
	for (const [cmd, args, reason] of [
		[process.execPath, ['scripts/release.mjs', '4.7.0'], /shared release version/],
		[process.execPath, ['scripts/bump-version.mjs', '4.7.0'], /shared version/],
		['sh', ['scripts/publish-all.sh'], /disabled/],
	]) {
		const result = spawnSync(cmd, args, { cwd, encoding: 'utf8', env });
		assert.equal(result.status, 1);
		assert.match(result.stderr, reason);
		assert.equal(git('status', '--porcelain'), '');
	}
	write('packages/core/src/index.js', 'new');
	const pkg = read('packages/manual/package.json');
	pkg.engines.node = '>=24';
	write('packages/manual/package.json', pkg);
	write('release-plan.json', { base: 'v4.7.0', packages: entries(core, manual) });
	node('scripts/bump-version.mjs', '--apply-plan');
	assert.equal(read('packages/stripe/package.json').version, '4.7.0');
	assert.equal(read('packages/manual/package.json').dependencies.peer, '^4.7.0');
	assert.equal(read('package-lock.json').packages['packages/core'].version, '4.8.0');
	commit();
	git('push', '--quiet', 'origin', 'main', 'refs/tags/v4.7.0');
	const head = git('rev-parse', 'HEAD');
	node('scripts/release.mjs');
	assert.throws(() => readFileSync(join(cwd, '.git/published')), { code: 'ENOENT' });
	node('scripts/release.mjs', '--publish', head, 'core@4.8.0', 'manual@4.7.1');
	assert.equal(readFileSync(join(cwd, '.git/published'), 'utf8'), 'core\nmanual\n');
	assert.equal(git('rev-list', '-1', 'sdk-release-' + head), head);
	node('scripts/check-sync.mjs');
	node('scripts/release.mjs');
});
