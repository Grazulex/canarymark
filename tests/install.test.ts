import { execFileSync } from 'node:child_process';
import {
	chmodSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	readdirSync,
	realpathSync,
	rmSync,
	statSync,
	symlinkSync,
	writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import type { LureBatch, VariableNames } from '../src/core/api-client.js';
import { definedNames, readLureValues } from '../src/core/env-file.js';
import { isTrackedByGit } from '../src/core/git.js';
import { type InstallDeps, type InstallOptions, install } from '../src/core/install.js';
import { fingerprint, getInstall, saveInstall } from '../src/core/state.js';
import { CliError } from '../src/utils/errors.js';

const OPTS: InstallOptions = {
	app: 'shop',
	environment: 'local',
	types: ['dns', 'http_key'],
	print: false,
	format: 'dotenv',
	productionHost: 'other',
};

const HEADER = '# Legacy archive settings';
const FOOTER = '# End legacy archive';

function batch(overrides: Partial<LureBatch> = {}): LureBatch {
	return {
		batch_id: 'b1',
		block: { header: HEADER, footer: FOOTER },
		lures: [
			{
				id: 'l1',
				type: 'dns',
				variables: [
					{
						role: 'url',
						candidates: ['ARCHIVE_URL', 'ARCHIVE_ENDPOINT'],
						value: 'https://t-l1.example.test',
					},
				],
			},
			{
				id: 'l2',
				type: 'http_key',
				variables: [
					{ role: 'url', candidates: ['LEDGER_URL'], value: 'https://ledger.example.test' },
					{ role: 'key', candidates: ['LEDGER_KEY', 'LEDGER_TOKEN'], value: 'lk_123' },
				],
			},
		],
		...overrides,
	};
}

type Calls = {
	ensureApp: string[];
	createLures: { appId: number; body: unknown }[];
	confirmLures: { appId: number; batchId: string; variables: VariableNames }[];
};

function fakeApi(
	opts: {
		batch?: LureBatch;
		ensureError?: Error;
		confirmError?: Error;
		onConfirm?: () => void;
	} = {}
): {
	api: InstallDeps['api'];
	calls: Calls;
} {
	const calls: Calls = { ensureApp: [], createLures: [], confirmLures: [] };
	const api: InstallDeps['api'] = {
		async ensureApp(name) {
			calls.ensureApp.push(name);
			if (opts.ensureError) {
				throw opts.ensureError;
			}
			return { id: 7, name };
		},
		async createLures(appId, body) {
			calls.createLures.push({ appId, body });
			return opts.batch ?? batch();
		},
		async confirmLures(appId, batchId, variables) {
			calls.confirmLures.push({ appId, batchId, variables });
			opts.onConfirm?.();
			if (opts.confirmError) {
				throw opts.confirmError;
			}
			return { presence: 'declared' };
		},
	};
	return { api, calls };
}

const totalCalls = (c: Calls) => c.ensureApp.length + c.createLures.length + c.confirmLures.length;

function snapshot(root: string): Record<string, string> {
	const out: Record<string, string> = {};
	const walk = (d: string) => {
		for (const entry of readdirSync(d, { withFileTypes: true })) {
			const p = join(d, entry.name);
			if (entry.isDirectory()) {
				walk(p);
			} else {
				out[p] = readFileSync(p, 'utf8');
			}
		}
	};
	walk(root);
	return out;
}

const ENV = 'APP_NAME=shop\nARCHIVE_DISK=s3\n';
const EXAMPLE = 'APP_NAME=\n';

let dir: string;
let config: string;
let previous: string | undefined;

beforeEach(() => {
	previous = process.env.XDG_CONFIG_HOME;
	dir = mkdtempSync(join(tmpdir(), 'canarymark-project-'));
	config = mkdtempSync(join(tmpdir(), 'canarymark-config-'));
	process.env.XDG_CONFIG_HOME = config;
	writeFileSync(join(dir, '.env'), ENV);
	writeFileSync(join(dir, '.env.example'), EXAMPLE);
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

const envFile = () => readFileSync(join(dir, '.env'), 'utf8');
const exampleFile = () => readFileSync(join(dir, '.env.example'), 'utf8');

describe('install', () => {
	test('production prints and writes nothing', async () => {
		const { api, calls } = fakeApi();
		const before = snapshot(dir);
		const r = await install({ ...OPTS, environment: 'production' }, { api, cwd: dir });
		expect(snapshot(dir)).toEqual(before);
		expect(r.status).toBe('printed');
		expect(r.printed).toContain(HEADER);
		expect(r.printed).toContain('ARCHIVE_URL=https://t-l1.example.test');
		expect(calls.confirmLures).toHaveLength(1);
		expect(getInstall(realpathSync(dir), 'production')?.written).toBe(false);
	});

	test.each(['ci', 'staging'] as const)('%s prints even without --print', async (environment) => {
		const { api } = fakeApi();
		const before = snapshot(dir);
		const r = await install({ ...OPTS, environment }, { api, cwd: dir });
		expect(r.status).toBe('printed');
		expect(snapshot(dir)).toEqual(before);
	});

	test('local writes the block and example, then confirms chosen names', async () => {
		const { api, calls } = fakeApi();
		const r = await install(OPTS, { api, cwd: dir });
		expect(r.status).toBe('written');
		expect(r.printed).toBeUndefined();
		expect(envFile()).toBe(
			`${ENV}${HEADER}\nARCHIVE_URL=https://t-l1.example.test\nLEDGER_URL=https://ledger.example.test\nLEDGER_KEY=lk_123\n${FOOTER}\n`
		);
		expect(exampleFile()).toBe(`${EXAMPLE}ARCHIVE_URL=\nLEDGER_URL=\nLEDGER_KEY=\n`);
		expect(calls.ensureApp).toEqual(['shop']);
		expect(calls.createLures).toEqual([
			{ appId: 7, body: { environment: 'local', profile: 'dotenv', types: ['dns', 'http_key'] } },
		]);
		expect(calls.confirmLures).toEqual([
			{
				appId: 7,
				batchId: 'b1',
				variables: {
					l1: { url: 'ARCHIVE_URL' },
					l2: { url: 'LEDGER_URL', key: 'LEDGER_KEY' },
				},
			},
		]);
		const state = getInstall(realpathSync(dir), 'local');
		expect(state).toEqual({
			appId: 7,
			appName: 'shop',
			environment: 'local',
			written: true,
			header: HEADER,
			footer: FOOTER,
			lures: [
				{
					id: 'l1',
					type: 'dns',
					variables: { url: 'ARCHIVE_URL' },
					fingerprints: { url: fingerprint('https://t-l1.example.test') },
				},
				{
					id: 'l2',
					type: 'http_key',
					variables: { url: 'LEDGER_URL', key: 'LEDGER_KEY' },
					fingerprints: {
						url: fingerprint('https://ledger.example.test'),
						key: fingerprint('lk_123'),
					},
				},
			],
		});
		expect(JSON.stringify(state)).not.toContain('lk_123');
		expect(JSON.stringify(state)).not.toContain('t-l1.example.test');
	});

	test('local without .env.example only writes .env', async () => {
		rmSync(join(dir, '.env.example'));
		const { api } = fakeApi();
		await install(OPTS, { api, cwd: dir });
		expect(existsSync(join(dir, '.env.example'))).toBe(false);
		expect(envFile()).toContain(HEADER);
	});

	test('sends the laravel profile when detected', async () => {
		writeFileSync(join(dir, 'composer.json'), '{"require":{"laravel/framework":"^11.0"}}');
		const { api, calls } = fakeApi();
		await install(OPTS, { api, cwd: dir });
		expect(calls.createLures[0]?.body).toMatchObject({ profile: 'laravel' });
	});

	test('never requests aws', async () => {
		const { api, calls } = fakeApi();
		const types = ['dns', 'aws'] as unknown as InstallOptions['types'];
		await expect(install({ ...OPTS, types }, { api, cwd: dir })).rejects.toBeInstanceOf(CliError);
		await expect(
			install({ ...OPTS, types: ['nope'] as unknown as InstallOptions['types'] }, { api, cwd: dir })
		).rejects.toBeInstanceOf(CliError);
		await expect(install({ ...OPTS, types: [] }, { api, cwd: dir })).rejects.toBeInstanceOf(
			CliError
		);
		expect(totalCalls(calls)).toBe(0);
		expect(envFile()).toBe(ENV);
	});

	test('refuses when the block already exists and points to uninstall', async () => {
		writeFileSync(join(dir, '.env'), `${ENV}${HEADER}\nARCHIVE_URL=x\n${FOOTER}\n`);
		saveInstall(realpathSync(dir), {
			appId: 7,
			appName: 'shop',
			environment: 'local',
			written: true,
			header: HEADER,
			footer: FOOTER,
			lures: [],
		});
		const { api, calls } = fakeApi();
		const error = await install(OPTS, { api, cwd: dir }).catch((e) => e);
		expect(error).toBeInstanceOf(CliError);
		expect(error.message).toContain('uninstall');
		expect(totalCalls(calls)).toBe(0);
	});

	test.each([
		['local', true],
		['local', false],
		['production', false],
	] as const)(
		'refuses whenever a state exists for %s (written: %s) and points to uninstall',
		async (environment, written) => {
			// Even when the header is gone from .env: the old lures are still live on the API.
			saveInstall(realpathSync(dir), {
				appId: 7,
				appName: 'shop',
				environment,
				written,
				header: '# Old header',
				footer: '# Old footer',
				lures: [],
			});
			const before = snapshot(dir);
			const { api, calls } = fakeApi();
			const error = await install(
				{ ...OPTS, environment, print: !written },
				{ api, cwd: dir }
			).catch((e) => e);
			expect(error).toBeInstanceOf(CliError);
			expect(error.message).toContain('canarymark uninstall');
			expect(totalCalls(calls)).toBe(0);
			expect(snapshot(dir)).toEqual(before);
			expect(getInstall(realpathSync(dir), environment)?.header).toBe('# Old header');
		}
	);

	test('a name present in .env.example counts as taken', async () => {
		writeFileSync(join(dir, '.env.example'), `${EXAMPLE}ARCHIVE_URL=\nLEDGER_KEY=default\n`);
		const { api, calls } = fakeApi();
		await install(OPTS, { api, cwd: dir });
		expect(calls.confirmLures[0]?.variables).toEqual({
			l1: { url: 'ARCHIVE_ENDPOINT' },
			l2: { url: 'LEDGER_URL', key: 'LEDGER_TOKEN' },
		});
		expect(exampleFile()).toBe(
			`${EXAMPLE}ARCHIVE_URL=\nLEDGER_KEY=default\nARCHIVE_ENDPOINT=\nLEDGER_URL=\nLEDGER_TOKEN=\n`
		);
	});

	test('warns when the laravel config is cached', async () => {
		writeFileSync(join(dir, 'composer.json'), '{"require":{"laravel/framework":"^11.0"}}');
		mkdirSync(join(dir, 'bootstrap/cache'), { recursive: true });
		writeFileSync(join(dir, 'bootstrap/cache/config.php'), '<?php return [];');
		const { api } = fakeApi();
		const r = await install(OPTS, { api, cwd: dir });
		expect(r.warnings.join('\n')).toContain('config:cache');
	});

	test('no config warning without a cached config', async () => {
		writeFileSync(join(dir, 'composer.json'), '{"require":{"laravel/framework":"^11.0"}}');
		const { api } = fakeApi();
		const r = await install(OPTS, { api, cwd: dir });
		expect(r.warnings).toEqual([]);
	});

	test('skips a taken candidate', async () => {
		writeFileSync(join(dir, '.env'), `${ENV}ARCHIVE_URL=mine\nexport LEDGER_KEY=mine\n`);
		const { api, calls } = fakeApi();
		await install(OPTS, { api, cwd: dir });
		expect(calls.confirmLures[0]?.variables).toEqual({
			l1: { url: 'ARCHIVE_ENDPOINT' },
			l2: { url: 'LEDGER_URL', key: 'LEDGER_TOKEN' },
		});
		expect(envFile()).toContain('ARCHIVE_ENDPOINT=https://t-l1.example.test');
		expect(readLureValues(envFile(), ['ARCHIVE_URL']).get('ARCHIVE_URL')).toBe('mine');
	});

	test('two variables never get the same name', async () => {
		const b = batch();
		const [first, second] = b.lures;
		if (!first || !second) throw new Error('fixture');
		second.variables = [
			{ role: 'url', candidates: ['ARCHIVE_URL', 'LEDGER_URL'], value: 'https://x.example.test' },
			{ role: 'key', candidates: ['LEDGER_KEY'], value: 'k' },
		];
		const { api, calls } = fakeApi({ batch: b });
		await install(OPTS, { api, cwd: dir });
		expect(calls.confirmLures[0]?.variables.l2).toEqual({ url: 'LEDGER_URL', key: 'LEDGER_KEY' });
	});

	test('stops when all candidates are taken', async () => {
		const content = `${ENV}ARCHIVE_URL=a\nARCHIVE_ENDPOINT=b\n`;
		writeFileSync(join(dir, '.env'), content);
		const { api, calls } = fakeApi();
		await expect(install(OPTS, { api, cwd: dir })).rejects.toBeInstanceOf(CliError);
		expect(envFile()).toBe(content);
		expect(exampleFile()).toBe(EXAMPLE);
		expect(calls.confirmLures).toHaveLength(0);
		expect(getInstall(realpathSync(dir), 'local')).toBeNull();
	});

	test('refuses when .env is tracked by git', async () => {
		execFileSync('git', ['init', '-q'], { cwd: dir });
		execFileSync('git', ['add', '-f', '.env'], { cwd: dir });
		const { api, calls } = fakeApi();
		const error = await install(OPTS, { api, cwd: dir }).catch((e) => e);
		expect(error).toBeInstanceOf(CliError);
		expect(error.message).toContain('Git');
		expect(totalCalls(calls)).toBe(0);
		expect(envFile()).toBe(ENV);
	});

	test('refuses when .env is missing and suggests --print', async () => {
		rmSync(join(dir, '.env'));
		const { api, calls } = fakeApi();
		const error = await install(OPTS, { api, cwd: dir }).catch((e) => e);
		expect(error).toBeInstanceOf(CliError);
		expect(error.message).toContain('--print');
		expect(totalCalls(calls)).toBe(0);
		expect(existsSync(join(dir, '.env'))).toBe(false);
	});

	test('removes the block if confirm fails after writing', async () => {
		const { api, calls } = fakeApi({ confirmError: new CliError('Batch revoked') });
		await expect(install(OPTS, { api, cwd: dir })).rejects.toThrow('Batch revoked');
		expect(calls.confirmLures).toHaveLength(1);
		expect(envFile()).toBe(ENV);
		expect(exampleFile()).toBe(EXAMPLE);
		expect(getInstall(realpathSync(dir), 'local')).toBeNull();
	});

	test('keys the state by the real path of a symlinked cwd', async () => {
		const link = join(config, 'project-link');
		symlinkSync(dir, link);
		const { api } = fakeApi();
		await install(OPTS, { api, cwd: link });
		const raw = JSON.parse(readFileSync(join(config, 'canarymark', 'state.json'), 'utf8'));
		expect(Object.keys(raw)).toEqual([realpathSync(dir)]);
		expect(getInstall(realpathSync(dir), 'local')?.written).toBe(true);
	});

	test('a failed rollback says which lines to delete by hand', async () => {
		const { api } = fakeApi({
			confirmError: new CliError('Batch revoked'),
			// The project folder becomes read-only: restoring the files cannot work.
			onConfirm: () => chmodSync(dir, 0o500),
		});
		try {
			const error = await install(OPTS, { api, cwd: dir }).catch((e) => e);
			expect(error).toBeInstanceOf(CliError);
			expect(error.message).toContain('could not be removed');
			expect(error.message).toContain(HEADER);
			expect(error.message).toContain(FOOTER);
			expect(error.message).toContain('by hand');
		} finally {
			chmodSync(dir, 0o700);
		}
		expect(getInstall(realpathSync(dir), 'local')).toBeNull();
	});

	test.each([false, true])(
		'a corrupt state fails before any API call (print: %s)',
		async (print) => {
			mkdirSync(join(config, 'canarymark'), { recursive: true });
			writeFileSync(join(config, 'canarymark', 'state.json'), '{not json');
			for (const environment of ['local', 'production'] as const) {
				const { api, calls } = fakeApi();
				await expect(
					install({ ...OPTS, print, environment }, { api, cwd: dir })
				).rejects.toBeInstanceOf(CliError);
				expect(calls.ensureApp).toHaveLength(0);
				expect(calls.createLures).toHaveLength(0);
			}
			expect(envFile()).toBe(ENV);
		}
	);

	test('an API 402 leaves every file untouched', async () => {
		const before = snapshot(dir);
		const { api, calls } = fakeApi({ ensureError: new CliError('Quota exceeded', 1) });
		await expect(install(OPTS, { api, cwd: dir })).rejects.toThrow('Quota exceeded');
		expect(snapshot(dir)).toEqual(before);
		expect(calls.createLures).toHaveLength(0);
		expect(existsSync(join(config, 'canarymark', 'state.json'))).toBe(false);
	});

	test.each(['\n', '\r'])('rejects line breaks from the API (%j) before writing', async (br) => {
		const cases: LureBatch[] = [
			batch({ block: { header: `${HEADER}${br}EVIL=1`, footer: FOOTER } }),
			batch({ block: { header: HEADER, footer: `${FOOTER}${br}EVIL=1` } }),
		];
		const value = batch();
		const lure = value.lures[0];
		if (!lure?.variables[0]) throw new Error('fixture');
		lure.variables[0].value = `x${br}EVIL=1`;
		cases.push(value);
		const name = batch();
		const nameLure = name.lures[0];
		if (!nameLure?.variables[0]) throw new Error('fixture');
		nameLure.variables[0].candidates = [`ARCHIVE_URL${br}EVIL`];
		cases.push(name);

		for (const b of cases) {
			for (const environment of ['local', 'production'] as const) {
				const { api, calls } = fakeApi({ batch: b });
				const before = snapshot(dir);
				await expect(install({ ...OPTS, environment }, { api, cwd: dir })).rejects.toBeInstanceOf(
					CliError
				);
				expect(snapshot(dir)).toEqual(before);
				expect(calls.confirmLures).toHaveLength(0);
			}
		}
		expect(existsSync(join(config, 'canarymark', 'state.json'))).toBe(false);
	});

	test.each([
		'1ARCHIVE',
		'ARCHIVE-URL',
		'ARCHIVE URL',
		'',
		'archive_url',
		'Archive_URL',
		'_ARCHIVE',
	])('rejects an invalid variable name %j', async (bad) => {
		const b = batch();
		const lure = b.lures[0];
		if (!lure?.variables[0]) throw new Error('fixture');
		lure.variables[0].candidates = [bad];
		const { api, calls } = fakeApi({ batch: b });
		await expect(install(OPTS, { api, cwd: dir })).rejects.toBeInstanceOf(CliError);
		expect(envFile()).toBe(ENV);
		expect(calls.confirmLures).toHaveLength(0);
	});

	test.each(['dotenv', 'json', 'yaml'] as const)('prints %s', async (format) => {
		const { api } = fakeApi();
		const r = await install({ ...OPTS, print: true, format }, { api, cwd: dir });
		expect(r.status).toBe('printed');
		const printed = r.printed ?? '';
		const expected = {
			ARCHIVE_URL: 'https://t-l1.example.test',
			LEDGER_URL: 'https://ledger.example.test',
			LEDGER_KEY: 'lk_123',
		};
		let parsed: Record<string, string>;
		if (format === 'json') {
			parsed = JSON.parse(printed);
		} else if (format === 'yaml') {
			parsed = {};
			for (const line of printed.split('\n')) {
				if (line === '' || line.startsWith('#')) continue;
				const match = /^("[A-Z][A-Z0-9_]*"): (".*")$/.exec(line);
				expect(match, line).not.toBeNull();
				parsed[JSON.parse(match?.[1] as string)] = JSON.parse(match?.[2] as string);
			}
		} else {
			const names = [...definedNames(printed)];
			parsed = Object.fromEntries(readLureValues(printed, names));
			expect(printed.split('\n')[0]).toBe(HEADER);
		}
		expect(parsed).toEqual(expected);
		if (format === 'yaml') {
			expect(printed).toContain('"LEDGER_KEY": "lk_123"');
		}
		expect(envFile()).toBe(ENV);
		expect(exampleFile()).toBe(EXAMPLE);
		expect(getInstall(realpathSync(dir), 'local')?.written).toBe(false);
	});

	test('--print with a real .env does not read it', async () => {
		writeFileSync(join(dir, '.env'), 'ARCHIVE_URL=taken\n');
		chmodSync(join(dir, '.env'), 0o000);
		try {
			const { api, calls } = fakeApi();
			const r = await install({ ...OPTS, print: true }, { api, cwd: dir });
			expect(r.status).toBe('printed');
			expect(calls.confirmLures[0]?.variables.l1).toEqual({ url: 'ARCHIVE_URL' });
		} finally {
			chmodSync(join(dir, '.env'), 0o600);
		}
		expect(statSync(join(dir, '.env')).size).toBe('ARCHIVE_URL=taken\n'.length);
	});
});

describe('isTrackedByGit', () => {
	test('false outside a repository', () => {
		expect(isTrackedByGit(join(dir, '.env'))).toBe(false);
	});

	test('false when untracked, true when tracked', () => {
		execFileSync('git', ['init', '-q'], { cwd: dir });
		expect(isTrackedByGit(join(dir, '.env'))).toBe(false);
		execFileSync('git', ['add', '-f', '.env'], { cwd: dir });
		expect(isTrackedByGit(join(dir, '.env'))).toBe(true);
	});
});
