import { mkdtempSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { deleteToken, readToken, writeToken } from '../src/core/credentials.js';
import { credentialsPath } from '../src/core/paths.js';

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

describe('credentials', () => {
	test('respects XDG_CONFIG_HOME', () => {
		expect(credentialsPath()).toBe(join(dir, 'canarymark', 'credentials'));
	});

	test('writes the token with mode 0600', () => {
		writeToken('t');
		expect(statSync(credentialsPath()).mode & 0o777).toBe(0o600);
	});

	test('keeps the directory private', () => {
		writeToken('t');
		expect(statSync(join(dir, 'canarymark')).mode & 0o777).toBe(0o700);
	});

	test('reads back the token, trimmed', () => {
		writeToken('  secret-token\n');
		expect(readToken()).toBe('secret-token');
	});

	test('returns null when there is no token', () => {
		expect(readToken()).toBeNull();
	});

	test('deletes the token and tolerates a second deletion', () => {
		writeToken('t');
		deleteToken();
		expect(readToken()).toBeNull();
		expect(() => deleteToken()).not.toThrow();
	});

	test('tightens the mode of an existing wider file', () => {
		writeToken('a');
		writeToken('b');
		expect(statSync(credentialsPath()).mode & 0o777).toBe(0o600);
		expect(readToken()).toBe('b');
	});
});
