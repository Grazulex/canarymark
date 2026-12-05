import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import type { ApiClient, Status } from '../src/core/api-client.js';
import { removeBlock } from '../src/core/env-file.js';
import { TokenExistsError, snippets } from '../src/core/snippets.js';
import { type InstallState, getInstall, saveInstall } from '../src/core/state.js';
import { buildStatus } from '../src/core/status.js';
import {
	BlockNotFoundError,
	NoInstallError,
	findRemoteInstall,
	revokeRemote,
	uninstall,
} from '../src/core/uninstall.js';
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
		await expect(uninstall({ environment: 'local' }, { api, cwd: dir })).rejects.toBeInstanceOf(
			BlockNotFoundError
		);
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

	test('uninstall without an install changes nothing and points to --app', async () => {
		const { api, calls } = revokeApi();
		const error = await uninstall({ environment: 'local' }, { api, cwd: dir }).catch((e) => e);
		expect(error).toBeInstanceOf(NoInstallError);
		expect(error.message).toContain('--app <name>');
		expect(calls).toHaveLength(0);
	});

	test.each([
		['header gone', `${ENV}ARCHIVE_URL=x\n`],
		['footer gone', `${ENV}${HEADER}\nARCHIVE_URL=x\n`],
	])(
		'forced uninstall when the block is lost (%s): revokes, never touches .env',
		async (_l, env) => {
			seed(true);
			writeFileSync(join(dir, '.env'), env);
			const { api, calls } = revokeApi();
			const r = await uninstall({ environment: 'local', force: true }, { api, cwd: dir });
			expect(r.status).toBe('revoked_forgotten');
			expect(envFile()).toBe(env);
			expect(exampleFile()).toBe(EXAMPLE);
			expect(calls).toEqual([[7, 'local']]);
			expect(getInstall(dir, 'local')).toBeNull();
		}
	);

	test('forced uninstall works without any .env and keeps filled example keys', async () => {
		seed(true);
		rmSync(join(dir, '.env'));
		writeFileSync(join(dir, '.env.example'), `${EXAMPLE}ARCHIVE_URL=kept\nLEDGER_KEY=\n`);
		const { api, calls } = revokeApi();
		await uninstall({ environment: 'local', force: true }, { api, cwd: dir });
		expect(exampleFile()).toBe(`${EXAMPLE}ARCHIVE_URL=kept\n`);
		expect(calls).toHaveLength(1);
		expect(getInstall(dir, 'local')).toBeNull();
	});

	test('forced uninstall keeps everything when the revoke fails', async () => {
		seed(true);
		writeFileSync(join(dir, '.env'), ENV);
		const { api } = revokeApi(new CliError('boom'));
		await expect(
			uninstall({ environment: 'local', force: true }, { api, cwd: dir })
		).rejects.toThrow('boom');
		expect(envFile()).toBe(ENV);
		expect(exampleFile()).toBe(EXAMPLE_AFTER);
		expect(getInstall(dir, 'local')).not.toBeNull();
	});

	test('force does not change an uninstall whose block is present', async () => {
		seed(true);
		const { api } = revokeApi();
		const r = await uninstall({ environment: 'local', force: true }, { api, cwd: dir });
		expect(r.status).toBe('removed');
		expect(envFile()).toBe(ENV);
	});

	test('uninstall refuses an --app that is not the installed app', async () => {
		seed(true);
		const { api, calls } = revokeApi();
		await expect(
			uninstall({ environment: 'local', app: 'other' }, { api, cwd: dir })
		).rejects.toThrow(/"shop"/);
		expect(calls).toHaveLength(0);
		expect(envFile()).toBe(ENV + BLOCK);
	});
});

describe('uninstall by app name (no local state)', () => {
	function remoteApi(remote: Status) {
		const calls: string[] = [];
		const api: Pick<ApiClient, 'ensureApp' | 'status' | 'revokeLures'> = {
			async ensureApp(name) {
				calls.push(`ensureApp ${name}`);
				return { id: 9, name };
			},
			async status(appId, environment) {
				calls.push(`status ${appId} ${environment}`);
				return remote;
			},
			async revokeLures(appId, environment) {
				calls.push(`revoke ${appId} ${environment}`);
			},
		};
		return { api, calls };
	}

	test('finds the active decoys of the app, then revokes them', async () => {
		writeFileSync(join(dir, '.env'), ENV);
		const { api, calls } = remoteApi(REMOTE);
		const found = await findRemoteInstall({ app: 'shop', environment: 'local' }, { api });
		expect(found).toEqual({ appId: 9, lures: 2 });
		expect(calls).toEqual(['ensureApp shop', 'status 9 local']);
		await revokeRemote({ appId: 9, environment: 'local' }, { api });
		expect(calls).toEqual(['ensureApp shop', 'status 9 local', 'revoke 9 local']);
		expect(envFile()).toBe(ENV);
	});

	test('refuses when the app has no active decoy there', async () => {
		const { api, calls } = remoteApi({ ...REMOTE, presence: 'absent', lures: [] });
		await expect(
			findRemoteInstall({ app: 'shop', environment: 'production' }, { api })
		).rejects.toThrow(/No active decoys/);
		expect(calls).toEqual(['ensureApp shop', 'status 9 production']);
	});

	test('a declared environment without listed lures is still revocable', async () => {
		// e.g. a partial revoke left the batch confirmed: init would still get 409 there.
		const { api, calls } = remoteApi({ ...REMOTE, presence: 'declared', lures: [] });
		const found = await findRemoteInstall({ app: 'shop', environment: 'local' }, { api });
		expect(found).toEqual({ appId: 9, lures: 0 });
		expect(calls).toEqual(['ensureApp shop', 'status 9 local']);
	});

	test('refuses an empty app name before any call', async () => {
		const { api, calls } = remoteApi(REMOTE);
		await expect(findRemoteInstall({ app: '  ', environment: 'local' }, { api })).rejects.toThrow(
			CliError
		);
		expect(calls).toEqual([]);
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
				hits_url: 'https://hits.example.test/v1/apps/7/hits',
				routes: ['/backup.sql'],
			};
		},
	};
	return { api, calls };
}
const laravelProject = () =>
	writeFileSync(join(dir, 'composer.json'), '{"require":{"laravel/framework":"^11.0"}}');
const SNIP = {};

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

	test('snippets run twice refuses before replacing the token', async () => {
		seed(true);
		const { api } = tokenApi();
		await snippets({ environment: 'local' }, { api, cwd: dir, ...SNIP });
		const before = envFile();
		const second = tokenApi({ token: 'SecondTokenValue' });
		const error = await snippets(
			{ environment: 'local' },
			{ api: second.api, cwd: dir, ...SNIP }
		).catch((e) => e);
		expect(error).toBeInstanceOf(TokenExistsError);
		expect(error).toBeInstanceOf(CliError);
		expect(second.calls).toHaveLength(0);
		expect(envFile()).toBe(before);
	});

	test('snippets with replaceToken replaces the token line', async () => {
		seed(true);
		const { api } = tokenApi();
		await snippets({ environment: 'local' }, { api, cwd: dir, ...SNIP });
		const second = tokenApi({ token: 'SecondTokenValue' });
		await snippets(
			{ environment: 'local', replaceToken: true },
			{ api: second.api, cwd: dir, ...SNIP }
		);
		expect(second.calls).toHaveLength(1);
		expect(envFile().match(/SYNC_TOKEN=/g)).toHaveLength(1);
		expect(envFile()).toContain('SYNC_TOKEN=SecondTokenValue\n');
	});

	test('a printed environment records the token issue, never its value', async () => {
		seed(false, 'production');
		const { api } = tokenApi();
		await snippets({ environment: 'production' }, { api, cwd: dir, ...SNIP });
		const state = getInstall(dir, 'production');
		expect(state?.tokenVariable).toBe('SYNC_TOKEN');
		expect(typeof state?.tokenIssuedAt).toBe('string');
		expect(state?.hitsUrl).toBe('https://hits.example.test/v1/apps/7/hits');
		expect(readFileSync(join(config, 'canarymark', 'state.json'), 'utf8')).not.toContain(TOKEN);

		const second = tokenApi({ token: 'SecondTokenValue' });
		await expect(
			snippets({ environment: 'production' }, { api: second.api, cwd: dir, ...SNIP })
		).rejects.toBeInstanceOf(TokenExistsError);
		expect(second.calls).toHaveLength(0);

		// Replacing keeps the same name, so the line on the server is replaced, not duplicated.
		const third = tokenApi({ token: 'ThirdTokenValue', candidates: ['OTHER_TOKEN'] });
		const r = await snippets(
			{ environment: 'production', replaceToken: true },
			{ api: third.api, cwd: dir, ...SNIP }
		);
		expect(r.line).toBe('SYNC_TOKEN=ThirdTokenValue');
	});

	test('snippets --print-only creates no token and writes nothing', async () => {
		seed(true);
		laravelProject();
		const { api } = tokenApi();
		await snippets({ environment: 'local' }, { api, cwd: dir, ...SNIP });
		const env = envFile();
		const example = exampleFile();
		const state = readFileSync(join(config, 'canarymark', 'state.json'), 'utf8');

		const again = tokenApi({ token: 'SecondTokenValue' });
		const r = await snippets(
			{ environment: 'local', printOnly: true },
			{ api: again.api, cwd: dir, ...SNIP }
		);
		expect(again.calls).toHaveLength(0);
		expect(r.written).toBe(false);
		expect(r.line).toBe('SYNC_TOKEN=<your current app token>');
		expect(r.line).not.toContain(TOKEN);
		expect(r.snippets[0]?.content).toContain('https://hits.example.test/v1/apps/7/hits');
		expect(envFile()).toBe(env);
		expect(exampleFile()).toBe(example);
		expect(readFileSync(join(config, 'canarymark', 'state.json'), 'utf8')).toBe(state);
	});

	test('snippets --print-only before any token explains and calls nothing', async () => {
		seed(true);
		const { api, calls } = tokenApi();
		await expect(
			snippets({ environment: 'local', printOnly: true }, { api, cwd: dir, ...SNIP })
		).rejects.toThrow(/without --print-only/);
		expect(calls).toHaveLength(0);
	});

	test('snippets --print-only on a token from an older version says what is missing', async () => {
		seed(true);
		saveInstall(dir, {
			...(getInstall(dir, 'local') as InstallState),
			tokenVariable: 'SYNC_TOKEN',
		});
		const { api, calls } = tokenApi();
		await expect(
			snippets({ environment: 'local', printOnly: true }, { api, cwd: dir, ...SNIP })
		).rejects.toThrow(/hits URL .* not recorded/);
		expect(calls).toHaveLength(0);
	});

	test('the routes snippet uses the hits URL returned by the API', async () => {
		seed(true);
		laravelProject();
		const { api } = tokenApi();
		const r = await snippets({ environment: 'local' }, { api, cwd: dir });
		expect(r.snippets[0]?.content).toContain("'https://hits.example.test/v1/apps/7/hits'");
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
