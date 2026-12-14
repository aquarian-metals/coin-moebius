#!/usr/bin/env node
import { baseline, capture, git, workspaces } from './release-plan.mjs';

const args = process.argv.slice(2);
const tag = args.includes('--skip-git') ? null : baseline();
for (const { workspace, name, version } of workspaces()) {
	if (tag) {
		const expected = JSON.parse(git('show', tag + ':' + workspace + '/package.json'));
		if (expected.name !== name || expected.version !== version)
			throw Error('Tag mismatch for ' + name);
	}
	if (!args.includes('--skip-npm')) {
		const latest = capture('npm', 'view', name, 'dist-tags.latest', '--prefer-online');
		if (latest !== version)
			throw Error('Registry mismatch for ' + name + ' expected ' + version + ' got ' + latest);
	}
	console.log(name, version);
}
