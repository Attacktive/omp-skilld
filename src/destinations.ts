import { dirname, resolve } from 'node:path';
import { staging } from './internals.ts';
import type { NormalizedSource } from './internals.ts';
import { configuredSkillTargets, powerShellPaths } from './selective-installs.ts';

interface Destination {
	source: NormalizedSource;
	role: string;
	path: string;
	derived: boolean;
}

const pathKey = (path: string) => {
	// Destinations may not exist yet, so protect case-insensitive volumes without probing the disk.
	if (process.platform === 'win32' || process.platform === 'darwin') {
		return resolve(path).toLowerCase();
	}

	return resolve(path);
};

const destinations = (source: NormalizedSource) => {
	const { target, stamp } = source;
	const paths = { target, stamp, ...staging(target) };
	if (process.platform === 'win32' && configuredSkillTargets(source) !== undefined) {
		return { ...paths, ...powerShellPaths(paths.noise) };
	}

	return paths;
};

const describe = ({ source, role, path }: Destination) => {
	if (source.label === source.repo) {
		return `${source.repo} ${role} (${path})`;
	}

	return `${source.label} [${source.repo}] ${role} (${path})`;
};

const checkAncestors = (owners: Map<string, Destination>, reject: (first: Destination, second: Destination) => void) => {
	for (const [path, destination] of owners) {
		// Every staging path is a sibling of its target, so it has the same ancestors.
		if (destination.derived) {
			continue;
		}

		let child = path;
		while (true) {
			const parent = dirname(child);
			if (parent === child) {
				break;
			}

			const ancestor = owners.get(parent);
			if (ancestor !== undefined) {
				reject(ancestor, destination);
			}

			child = parent;
		}
	}
};

const reserve = (owners: Map<string, Destination>, source: NormalizedSource, reject: (first: Destination, second: Destination) => void) => {
	for (const [role, path] of Object.entries(destinations(source))) {
		const key = pathKey(path);
		const destination = { source, role, path, derived: role !== 'target' && role !== 'stamp' };
		const previous = owners.get(key);
		if (previous === undefined) {
			owners.set(key, destination);
		} else if (previous.role !== role || !destination.derived) {
			// Identical derived paths are already covered by the shared target diagnostic.
			reject(previous, destination);
		}
	}
};

/** Reserve all paths before checking ancestors, so declaration order never decides which source wins. */
const conflictingSources = (sources: NormalizedSource[], linkRoot: string, report: (message: string) => void) => {
	const blocked = new Set<NormalizedSource>();
	const owners = new Map<string, Destination>();

	const reject = (first: Destination, second: Destination) => {
		blocked.add(first.source);
		blocked.add(second.source);
		report(`Skipping conflicting destinations: ${describe(first)} overlaps ${describe(second)}. Keep targets, stamps, and staging paths separate.`);
	};

	for (const source of sources) {
		reserve(owners, source, reject);
	}

	checkAncestors(owners, reject);

	for (let path = pathKey(linkRoot); ; path = dirname(path)) {
		const owner = owners.get(path);
		if (owner !== undefined) {
			blocked.add(owner.source);
			report(`Skipping ${describe(owner)} because it would replace the OMP skills directory (${linkRoot}) or one of its ancestors.`);
		}

		if (path === dirname(path)) {
			break;
		}
	}

	return blocked;
};

export { conflictingSources };
