import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

vi.mock('../src/utils/prompts.js', () => ({
	confirm: vi.fn(),
	input: vi.fn(),
	select: vi.fn(),
	checkbox: vi.fn(),
	password: vi.fn(),
}));
vi.mock('../src/core/api-client.js', async (original) => ({
	...(await original<typeof import('../src/core/api-client.js')>()),
	apiFromEnv: vi.fn(),
}));
vi.mock('../src/core/test-runner.js', async (original) => ({
	...(await original<typeof import('../src/core/test-runner.js')>()),
	runTest: vi.fn(),
}));

const { apiFromEnv } = await import('../src/core/api-client.js');
const { runTest } = await import('../src/core/test-runner.js');
const prompts = await import('../src/utils/prompts.js');
const { getInstall, saveInstall } = await import('../src/core/state.js');
const { pasteHint } = await import('../src/commands/init.js');
const { snippets } = await import('../src/commands/snippets.js');
const { status } = await import('../src/commands/status.js');
const { test: testCommand } = await import('../src/commands/test.js');
const { uninstall } = await import('../src/commands/uninstall.js');
const { CliError } = await import('../src/utils/errors.js');

const HEADER = '# Legacy archive settings';
const FOOTER = '# End legacy archive';
const ENV = 'APP_NAME=shop\n';
const BLOCK = `${HEADER}\nARCHIVE_URL=https://x.example.test\n${FOOTER}\n`;

let dir: string;
let previous: string | undefined;
let out: string[];
let err: string[];

const confirm = vi.mocked(prompts.confirm);

function seed(opts: { written?: boolean; environment?: string; tokenVariable?: string } = {}) {
	saveInstall(dir, {
		appId: 7,
		appName: 'shop',
		environment: opts.environment ?? 'local',
		written: opts.written ?? true,
		header: HEADER,
		footer: FOOTER,
		...(opts.tokenVariable
			? {
					tokenVariable: opts.tokenVariable,
					tokenIssuedAt: '2026-12-01T00:00:00.000Z',
					hitsUrl: 'https://hits.example.test/v1/apps/7/hits',
				}
			: {}),
		lures: [{ id: 'l1', type: 'dns', variables: { url: 'ARCHIVE_URL' } }],
	});
}

function fakeApi() {
	const api = {
		ensureApp: vi.fn(async (name: string) => ({ id: 9, name })),
		status: vi.fn(async () => ({
			presence: 'declared' as const,
			verified_at: null,
			last_event_at: null,
			lures: [{ id: 'l1', type: 'dns' as const, state: 'active', variables: {} }],
		})),
		revokeLures: vi.fn(async () => {}),
		createAppToken: vi.fn(async () => ({
			token: 'NewTokenValue',
			candidates: ['SYNC_TOKEN'],
			hits_url: 'https://hits.example.test/v1/apps/7/hits',
			routes: [],
		})),
	};
	vi.mocked(apiFromEnv).mockReturnValue(api as never);
	return api;
}

beforeEach(() => {
	previous = process.env.XDG_CONFIG_HOME;
	dir = realpathSync(mkdtempSync(join(tmpdir(), 'cm-cli-')));
	process.env.XDG_CONFIG_HOME = join(dir, 'config');
	writeFileSync(join(dir, '.env'), ENV + BLOCK);
	writeFileSync(join(dir, '.env.example'), 'APP_NAME=\nARCHIVE_URL=\n');
	vi.spyOn(process, 'cwd').mockReturnValue(dir);
	out = [];
	err = [];
	vi.spyOn(console, 'log').mockImplementation((...a) => {
		out.push(a.join(' '));
	});
	vi.spyOn(console, 'error').mockImplementation((...a) => {
		err.push(a.join(' '));
	});
	vi.spyOn(process.stdout, 'write').mockImplementation((chunk) => {
		out.push(String(chunk));
		return true;
	});
	confirm.mockReset();
});

afterEach(() => {
	vi.restoreAllMocks();
	if (previous === undefined) {
		// biome-ignore lint/performance/noDelete: an env var must be removed, not set to "undefined"
		delete process.env.XDG_CONFIG_HOME;
	} else {
		process.env.XDG_CONFIG_HOME = previous;
	}
	rmSync(dir, { recursive: true, force: true });
});

describe('uninstall command', () => {
	const LOST =
		'Decoy block not found in .env: revoke the decoys anyway and forget this install? The file will not be touched.';

	test('a lost block asks an explicit confirmation, then revokes without touching .env', async () => {
		seed();
		writeFileSync(join(dir, '.env'), ENV);
		const api = fakeApi();
		confirm.mockResolvedValue(true);
		await uninstall({ env: 'local' });
		expect(confirm.mock.calls.map(([c]) => c.message)).toContain(LOST);
		expect(api.revokeLures).toHaveBeenCalledWith(7, 'local');
		expect(readFileSync(join(dir, '.env'), 'utf8')).toBe(ENV);
		expect(getInstall(dir, 'local')).toBeNull();
	});

	test('a lost block without confirmation changes nothing', async () => {
		seed();
		writeFileSync(join(dir, '.env'), ENV);
		const api = fakeApi();
		confirm.mockResolvedValueOnce(true).mockResolvedValueOnce(false);
		await expect(uninstall({ env: 'local' })).rejects.toBeInstanceOf(CliError);
		expect(api.revokeLures).not.toHaveBeenCalled();
		expect(getInstall(dir, 'local')).not.toBeNull();
	});

	test('--app revokes by app name when no state exists, after confirmation', async () => {
		const api = fakeApi();
		confirm.mockResolvedValue(true);
		await uninstall({ env: 'production', app: 'shop' });
		expect(api.ensureApp).toHaveBeenCalledWith('shop');
		expect(api.status).toHaveBeenCalledWith(9, 'production');
		expect(api.revokeLures).toHaveBeenCalledWith(9, 'production');
		expect(confirm.mock.calls.at(-1)?.[0].message).toContain('"shop"');
		expect(readFileSync(join(dir, '.env'), 'utf8')).toBe(ENV + BLOCK);
	});

	test('--app without confirmation revokes nothing', async () => {
		const api = fakeApi();
		confirm.mockResolvedValueOnce(true).mockResolvedValueOnce(false);
		await expect(uninstall({ env: 'production', app: 'shop' })).rejects.toBeInstanceOf(CliError);
		expect(api.revokeLures).not.toHaveBeenCalled();
	});

	test('no state and no --app explains the way out', async () => {
		const api = fakeApi();
		confirm.mockResolvedValue(true);
		await expect(uninstall({ env: 'local' })).rejects.toThrow('--app <name>');
		expect(api.ensureApp).not.toHaveBeenCalled();
	});
});

describe('status command', () => {
	test('a missing block exits non-zero and points to uninstall', async () => {
		seed();
		writeFileSync(join(dir, '.env'), ENV);
		fakeApi();
		const error = await status({ env: 'local' }).catch((e) => e);
		expect(error).toBeInstanceOf(CliError);
		expect(error.message).toContain('canarymark uninstall');
		expect(error.message).toContain('without touching');
	});

	test('a missing variable exits non-zero', async () => {
		seed();
		writeFileSync(join(dir, '.env'), `${ENV}${HEADER}\n${FOOTER}\n`);
		fakeApi();
		await expect(status({ env: 'local' })).rejects.toThrow('ARCHIVE_URL');
	});

	test('a complete block exits cleanly', async () => {
		seed();
		fakeApi();
		await expect(status({ env: 'local' })).resolves.toBeUndefined();
	});
});

describe('snippets command', () => {
	const REPLACE = 'this replaces the existing token; the one on your server will stop working';

	test('an existing token is replaced only after confirmation', async () => {
		seed({ written: false, environment: 'production', tokenVariable: 'SYNC_TOKEN' });
		const api = fakeApi();
		confirm.mockResolvedValue(false);
		await expect(snippets({ env: 'production' })).rejects.toBeInstanceOf(CliError);
		expect(confirm.mock.calls[0]?.[0].message).toContain(REPLACE);
		expect(api.createAppToken).not.toHaveBeenCalled();

		confirm.mockResolvedValue(true);
		await snippets({ env: 'production' });
		expect(api.createAppToken).toHaveBeenCalledTimes(1);
		expect(out.join('\n')).toContain('SYNC_TOKEN=NewTokenValue');
	});

	test('the first token needs no confirmation', async () => {
		seed({ written: false, environment: 'production' });
		const api = fakeApi();
		await snippets({ env: 'production' });
		expect(confirm).not.toHaveBeenCalled();
		expect(api.createAppToken).toHaveBeenCalledTimes(1);
	});

	test('--print-only creates no token and prints a placeholder', async () => {
		seed({ written: false, environment: 'production', tokenVariable: 'SYNC_TOKEN' });
		const api = fakeApi();
		await snippets({ env: 'production', printOnly: true });
		expect(confirm).not.toHaveBeenCalled();
		expect(api.createAppToken).not.toHaveBeenCalled();
		expect(out.join('\n')).toContain('SYNC_TOKEN=<your current app token>');
	});
});

describe('test command', () => {
	test('--no-wait with a skipped decoy exits non-zero and does not claim success', async () => {
		fakeApi();
		vi.mocked(runTest).mockResolvedValue({
			sensors: { dns: null, http: null },
			ok: false,
			warnings: ['Skipped the http_key decoy: LEDGER_KEY in .env is missing'],
		});
		await expect(testCommand({ env: 'local', wait: false })).rejects.toBeInstanceOf(CliError);
		expect(out.join('\n')).not.toContain('Decoys triggered');
	});

	test('--no-wait with every decoy triggered exits cleanly', async () => {
		fakeApi();
		vi.mocked(runTest).mockResolvedValue({ sensors: { dns: null }, ok: true, warnings: [] });
		await testCommand({ env: 'local', wait: false });
		expect(out.join('\n')).toContain('Decoys triggered');
	});
});

describe('init paste hint', () => {
	test.each(['ci', 'staging', 'production'] as const)(
		'%s reminds to check the names against the server .env',
		(environment) => {
			const hint = pasteHint(environment, 'other', false).join('\n');
			expect(hint).toContain('none of the printed variable names already exists');
		}
	);

	test('local needs no such reminder', () => {
		expect(pasteHint('local', 'other', false).join('\n')).not.toContain('already exists');
	});
});
