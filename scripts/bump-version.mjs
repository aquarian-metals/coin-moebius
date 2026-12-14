#!/usr/bin/env node
import { writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { baseline, plan, read, root } from './release-plan.mjs';

if (process.argv.length !== 3 || process.argv[2] !== '--apply-plan')
	throw Error('Use a reviewed release-plan.json and --apply-plan. A shared version is prohibited.');
const targets = plan(baseline(), true);
if (!targets.length) throw Error('No package changes planned.');
const lock = read('package-lock.json');
const updates = targets.map(({ workspace, version }) => {
	const file = workspace + '/package.json';
	const pkg = read(file);
	if (lock.packages[workspace]?.version !== pkg.version)
		throw Error('Lockfile mismatch for ' + workspace);
	lock.packages[workspace].version = version;
	pkg.version = version;
	return [file, JSON.stringify(pkg, null, '\t') + '\n'];
});
for (const [file, data] of updates) writeFileSync(resolve(root, file), data);
writeFileSync(resolve(root, 'package-lock.json'), JSON.stringify(lock, null, '\t') + '\n');
console.table(plan());
