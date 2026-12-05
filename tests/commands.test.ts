import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import type { ApiClient, Status } from '../src/core/api-client.js';
import { removeBlock } from '../src/core/env-file.js';
import { snippets } from '../src/core/snippets.js';
import { getInstall, saveInstall } from '../src/core/state.js';
import { buildStatus } from '../src/core/status.js';
import { uninstall } from '../src/core/uninstall.js';
import { CliError } from '../src/utils/errors.js';

const HEADER = '# Legacy archive settings';
const FOOTER = '# End legacy archive';
const ENV = 'APP_NAME=shop\nARCHIVE_DISK=s3\n';
const EXAMPLE = 'APP_NAME=\n';
const BLOCK = `${HEADER}\nARCHIVE_URL=https://secret-value.example.test\nLEDGER_KEY=lk_secret_123\n${FOOTER}\n`;
const EXAMPLE_AFTER = `${EXAMPLE}ARCHIVE_URL=\nLEDGER_KEY=\n`;

let dir: string;
let config: string;
let previous: string | undefined;

beforeEach(() => {
	previous = process.env.XDG_CONFIG_HOME;
	dir = realpathSync(mkdtempSync(join(tmpdir(), 'canarymark-project-')));
	config = mkdtempSync(join(tmpdir(), 'canarymark-config-'));
	process.env.XDG_CONFIG_HOME = config;
});

afterEach(() => {
	if (previous === undefined) {
		// biome-ignore lint/performance/noDelete: assigning undefined would store the string "undefined"
		delete process.env.XDG_CONFIG_HOME;
	} else {
		process.env.XDG_CONFIG_HOME = previous;
	}
	rmSync(dir, { recursive: true, force: true });
	rmSync(config, { recursive: true, force: true });
});

function seed(written: boolean, environment = 'local') {
	if (written) {
		writeFileSync(join(dir, '.env'), ENV + BLOCK);
		writeFileSync(join(dir, '.env.example'), EXAMPLE_AFTER);
	} else {
		writeFileSync(join(dir, '.env'), ENV);
		writeFileSync(join(dir, '.env.example'), EXAMPLE);
	}
	saveInstall(dir, {
		appId: 7,
		appName: 'shop',
		environment,
		written,
		header: HEADER,
		footer: FOOTER,
		lures: [
			{ id: 'l1', type: 'dns', variables: { url: 'ARCHIVE_URL' } },
			{ id: 'l2', type: 'http_key', variables: { key: 'LEDGER_KEY' } },
		],
	});
}

const envFile = () => readFileSync(join(dir, '.env'), 'utf8');
const exampleFile = () => readFileSync(join(dir, '.env.example'), 'utf8');

function revokeApi(error?: Error) {
	const calls: [number, string][] = [];
	const api: Pick<ApiClient, 'revokeLures'> = {
		async revokeLures(appId, environment) {
			calls.push([appId, environment]);
			if (error) {
				throw error;
			}
		},
	};
	return { api, calls };
}

const REMOTE: Status = {
	presence: 'verified',
	verified_at: '2026-12-01T10:00:00Z',
	last_event_at: null,
	lures: [
		{
			id: 'l1',
			type: 'dns',
			state: 'active',
			variables: { url: 'https://secret-value.example.test' },
		},
		{ id: 'l2', type: 'http_key', state: 'active', variables: { key: 'lk_secret_123' } },
	],
};

describe('status', () => {
	test('status reports a missing block', async () => {
		seed(true);
		writeFileSync(join(dir, '.env'), ENV);
		const report = await buildStatus(
			{ environment: 'local' },
			{ api: { status: async () => REMOTE }, cwd: dir }
		);
		expect(report.block).toBe('missing');
		expect(report.presence).toBe('verified');
	});

	test.each([
		['footer deleted', `${ENV}${HEADER}\nARCHIVE_URL=x\nLEDGER_KEY=y\n`],
		['header duplicated', `${ENV}${BLOCK}${HEADER}\n${FOOTER}\n`],
	])('status says the block cannot be located: %s', async (_label, content) => {
		seed(true);
		writeFileSync(join(dir, '.env'), content);
		const report = await buildStatus(
			{ environment: 'local' },
			{ api: { status: async () => REMOTE }, cwd: dir }
		);
		expect(report.block).toBe('missing');
	});

	test('status flags a lure variable deleted from the block', async () => {
		seed(true);
		writeFileSync(join(dir, '.env'), `${ENV}${HEADER}\nARCHIVE_URL=x\n${FOOTER}\n`);
		const report = await buildStatus(
			{ environment: 'local' },
			{ api: { status: async () => REMOTE }, cwd: dir }
		);
		expect(report.block).toBe('present');
		expect(report.missingVariables).toEqual(['LEDGER_KEY']);
	});

	test('status never prints a lure value', async () => {
		seed(true);
		const report = await buildStatus(
			{ environment: 'local' },
			{ api: { status: async () => REMOTE }, cwd: dir }
		);
		const dump = JSON.stringify(report);
		expect(dump).not.toContain('secret-value');
		expect(dump).not.toContain('lk_secret_123');
		expect(report.lures[0]?.variables).toEqual(['ARCHIVE_URL']);
		expect(report.block).toBe('present');
	});

	test('status of a printed install does not read the file', async () => {
		seed(false, 'production');
		const report = await buildStatus(
			{ environment: 'production' },
			{ api: { status: async () => REMOTE }, cwd: dir }
		);
		expect(report.block).toBe('not_local');
	});

	test('status without an install explains', async () => {
		await expect(
			buildStatus({ environment: 'local' }, { api: { status: async () => REMOTE }, cwd: dir })
		).rejects.toThrow(CliError);
	});
});

describe('uninstall', () => {
	test('uninstall restores the original bytes and revokes', async () => {
		seed(true);
		const { api, calls } = revokeApi();
		const r = await uninstall({ environment: 'local' }, { api, cwd: dir });
		expect(r.status).toBe('removed');
		expect(envFile()).toBe(ENV);
		expect(calls).toEqual([[7, 'local']]);
		expect(getInstall(dir, 'local')).toBeNull();
	});

	test('uninstall restores a file without trailing newline', async () => {
		seed(true);
		writeFileSync(join(dir, '.env'), `APP_NAME=shop${BLOCK.trimEnd()}`.replace('shop#', 'shop\n#'));
		const { api } = revokeApi();
		await uninstall({ environment: 'local' }, { api, cwd: dir });
		expect(envFile()).toBe('APP_NAME=shop');
	});

	test('uninstall of a printed install only revokes', async () => {
		seed(false, 'production');
		const before = envFile();
		const { api, calls } = revokeApi();
		const r = await uninstall({ environment: 'production' }, { api, cwd: dir });
		expect(r.status).toBe('revoked_only');
		expect(envFile()).toBe(before);
		expect(calls).toEqual([[7, 'production']]);
		expect(getInstall(dir, 'production')).toBeNull();
	});

	test('uninstall of a printed install never reads the env file', async () => {
		seed(false, 'production');
		rmSync(join(dir, '.env'));
		const { api, calls } = revokeApi();
		const r = await uninstall({ environment: 'production' }, { api, cwd: dir });
		expect(r.status).toBe('revoked_only');
		expect(calls).toHaveLength(1);
	});

	test('uninstall leaves the file untouched when the header is gone', async () => {
		seed(true);
		writeFileSync(join(dir, '.env'), `${ENV}ARCHIVE_URL=x\n`);
		const { api, calls } = revokeApi();
		await expect(uninstall({ environment: 'local' }, { api, cwd: dir })).rejects.toThrow(CliError);
		expect(envFile()).toBe(`${ENV}ARCHIVE_URL=x\n`);
		expect(exampleFile()).toBe(EXAMPLE_AFTER);
		expect(calls).toHaveLength(0);
		expect(getInstall(dir, 'local')).not.toBeNull();
	});

	test('uninstall removes the example keys it added in local', async () => {
		seed(true);
		const { api } = revokeApi();
		await uninstall({ environment: 'local' }, { api, cwd: dir });
		expect(exampleFile()).toBe(EXAMPLE);
	});

	test('uninstall restores both files when the revoke fails', async () => {
		seed(true);
		const { api } = revokeApi(new CliError('boom'));
		await expect(uninstall({ environment: 'local' }, { api, cwd: dir })).rejects.toThrow('boom');
		expect(envFile()).toBe(ENV + BLOCK);
		expect(exampleFile()).toBe(EXAMPLE_AFTER);
		expect(getInstall(dir, 'local')).not.toBeNull();
	});

	test('uninstall without an install changes nothing', async () => {
		const { api, calls } = revokeApi();
		await expect(uninstall({ environment: 'local' }, { api, cwd: dir })).rejects.toThrow(CliError);
		expect(calls).toHaveLength(0);
	});
});

const TOKEN = 'T0kenValueABCDEFGHIJKLMNOPQRSTUVWXYZ012345';
function tokenApi(over: Partial<{ candidates: string[]; token: string }> = {}) {
	const calls: [number, string][] = [];
	const api = {
		async createAppToken(appId: number, environment: string) {
			calls.push([appId, environment]);
			return {
				token: over.token ?? TOKEN,
				candidates: over.candidates ?? ['SYNC_TOKEN', 'MIRROR_TOKEN', 'RELAY_TOKEN'],
				hits_url: 'https://api.example.test/v1/apps/7/hits',
				routes: ['/backup.sql'],
			};
		},
	};
	return { api, calls };
}
const SNIP = { apiUrl: 'https://api.example.test' };

describe('snippets', () => {
	test('snippets adds the token to the local block', async () => {
		seed(true);
		writeFileSync(join(dir, 'composer.json'), '{"require":{"laravel/framework":"^11.0"}}');
		const { api, calls } = tokenApi();
		const r = await snippets({ environment: 'local' }, { api, cwd: dir, ...SNIP });
		expect(r.written).toBe(true);
		expect(r.variable).toBe('SYNC_TOKEN');
		expect(calls).toEqual([[7, 'local']]);
		expect(envFile()).toBe(
			`${ENV}${HEADER}\nARCHIVE_URL=https://secret-value.example.test\nLEDGER_KEY=lk_secret_123\nSYNC_TOKEN=${TOKEN}\n${FOOTER}\n`
		);
		expect(exampleFile()).toBe(`${EXAMPLE_AFTER}SYNC_TOKEN=\n`);
		expect(r.snippets.map((s) => s.path)).toEqual([
			'routes/web.php',
			'config/services.php',
			'public/robots.txt',
		]);
		expect(r.snippets[1]?.content).toContain("env('SYNC_TOKEN')");
		// the token is never persisted in state.json
		expect(readFileSync(join(config, 'canarymark', 'state.json'), 'utf8')).not.toContain(TOKEN);
		expect(getInstall(dir, 'local')?.tokenVariable).toBe('SYNC_TOKEN');

		// the block stays removable byte for byte
		expect(removeBlock(envFile(), HEADER, FOOTER)).toBe(ENV);
		const { api: revoke } = revokeApi();
		await uninstall({ environment: 'local' }, { api: revoke, cwd: dir });
		expect(envFile()).toBe(ENV);
		expect(exampleFile()).toBe(EXAMPLE);
	});

	test('snippets run twice replaces the token line', async () => {
		seed(true);
		const { api } = tokenApi();
		await snippets({ environment: 'local' }, { api, cwd: dir, ...SNIP });
		const second = tokenApi({ token: 'SecondTokenValue' });
		await snippets({ environment: 'local' }, { api: second.api, cwd: dir, ...SNIP });
		expect(envFile().match(/SYNC_TOKEN=/g)).toHaveLength(1);
		expect(envFile()).toContain('SYNC_TOKEN=SecondTokenValue\n');
	});

	test('snippets skips a candidate already defined in .env', async () => {
		seed(true);
		writeFileSync(join(dir, '.env'), `SYNC_TOKEN=mine\n${BLOCK}`);
		const { api } = tokenApi();
		const r = await snippets({ environment: 'local' }, { api, cwd: dir, ...SNIP });
		expect(r.variable).toBe('MIRROR_TOKEN');
	});

	test('snippets only prints the token outside local', async () => {
		seed(false, 'production');
		const before = envFile();
		const { api, calls } = tokenApi();
		const r = await snippets({ environment: 'production' }, { api, cwd: dir, ...SNIP });
		expect(r.written).toBe(false);
		expect(r.line).toBe(`SYNC_TOKEN=${TOKEN}`);
		expect(calls).toEqual([[7, 'production']]);
		expect(envFile()).toBe(before);
		expect(exampleFile()).toBe(EXAMPLE);
		expect(readFileSync(join(config, 'canarymark', 'state.json'), 'utf8')).not.toContain(TOKEN);
	});

	test('snippets fails before any API call when the block is gone', async () => {
		seed(true);
		writeFileSync(join(dir, '.env'), ENV);
		const { api, calls } = tokenApi();
		await expect(snippets({ environment: 'local' }, { api, cwd: dir, ...SNIP })).rejects.toThrow(
			CliError
		);
		expect(calls).toHaveLength(0);
		expect(envFile()).toBe(ENV);
	});

	test('snippets rejects a token with a line break and an invalid name', async () => {
		seed(true);
		const bad = tokenApi({ token: 'a\nB=c' });
		await expect(
			snippets({ environment: 'local' }, { api: bad.api, cwd: dir, ...SNIP })
		).rejects.toThrow(CliError);
		const badName = tokenApi({ candidates: ['bad name'] });
		await expect(
			snippets({ environment: 'local' }, { api: badName.api, cwd: dir, ...SNIP })
		).rejects.toThrow(CliError);
		expect(envFile()).toBe(ENV + BLOCK);
	});
});
