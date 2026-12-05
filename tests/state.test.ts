import {
	chmodSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	readdirSync,
	rmSync,
	statSync,
	writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { statePath } from '../src/core/paths.js';
import { type InstallState, deleteInstall, getInstall, saveInstall } from '../src/core/state.js';
import { CliError } from '../src/utils/errors.js';

const INSTALL: InstallState = {
	appId: 7,
	appName: 'shop',
	environment: 'local',
	written: true,
	header: '# header',
	footer: '# footer',
	lures: [{ id: 'l1', type: 'dns', variables: { url: 'DB_BACKUP_URL' } }],
};

let dir: string;
let previous: string | undefined;

beforeEach(() => {
	previous = process.env.XDG_CONFIG_HOME;
	dir = mkdtempSync(join(tmpdir(), 'canarymark-'));
	process.env.XDG_CONFIG_HOME = dir;
});

afterEach(() => {
	if (previous === undefined) {
		// biome-ignore lint/performance/noDelete: assigning undefined would store the string "undefined"
		delete process.env.XDG_CONFIG_HOME;
	} else {
		process.env.XDG_CONFIG_HOME = previous;
	}
	rmSync(dir, { recursive: true, force: true });
});

describe('state', () => {
	test('returns null when nothing is saved', () => {
		expect(getInstall('/p', 'local')).toBeNull();
	});

	test('round-trips an install', () => {
		saveInstall('/p', INSTALL);
		expect(getInstall('/p', 'local')).toEqual(INSTALL);
	});

	test('keys by project and environment', () => {
		saveInstall('/p', INSTALL);
		saveInstall('/p', { ...INSTALL, environment: 'production', written: false });
		saveInstall('/q', { ...INSTALL, appId: 9 });
		expect(getInstall('/p', 'production')?.written).toBe(false);
		expect(getInstall('/q', 'local')?.appId).toBe(9);
		expect(getInstall('/p', 'local')?.appId).toBe(7);
	});

	test('deletes one install only', () => {
		saveInstall('/p', INSTALL);
		saveInstall('/p', { ...INSTALL, environment: 'ci' });
		deleteInstall('/p', 'local');
		expect(getInstall('/p', 'local')).toBeNull();
		expect(getInstall('/p', 'ci')).not.toBeNull();
		deleteInstall('/nope', 'local');
	});

	test('state is 0600 and never holds values', () => {
		saveInstall('/p', INSTALL);
		expect(statSync(statePath()).mode & 0o777).toBe(0o600);
		expect(readFileSync(statePath(), 'utf8')).not.toContain('value');
	});

	test('a corrupt or malformed state file fails loudly and is left untouched', () => {
		mkdirSync(join(dir, 'canarymark'), { recursive: true });
		for (const bad of ['{nope', '[]', '{"/p":"x"}', '{"/p":{"local":"x"}}']) {
			writeFileSync(statePath(), bad);
			expect(() => getInstall('/p', 'local')).toThrow(CliError);
			expect(() => saveInstall('/p', INSTALL)).toThrow(statePath());
			expect(readFileSync(statePath(), 'utf8')).toBe(bad);
		}
	});

	test('a pre-existing 0644 state file ends 0600, with no temp file left', () => {
		mkdirSync(join(dir, 'canarymark'), { recursive: true });
		writeFileSync(statePath(), '{}', { mode: 0o644 });
		chmodSync(statePath(), 0o644);
		saveInstall('/p', INSTALL);
		expect(statSync(statePath()).mode & 0o777).toBe(0o600);
		expect(readdirSync(join(dir, 'canarymark'))).toEqual(['state.json']);
	});
});
