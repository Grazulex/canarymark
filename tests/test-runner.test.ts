import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { fingerprint, saveInstall } from '../src/core/state.js';
import {
	type TestRunnerDeps,
	expectedSensors,
	freshDnsName,
	randomNonce,
	runTest,
} from '../src/core/test-runner.js';
import { CliError } from '../src/utils/errors.js';

const URL_DNS = 'https://s3-eu-a7f3c2e2b2d4qk6m.t.d.net';
const DNS_ID = 'a7f3c2e2b2d4qk6m';
const HTTP_ID = 'k9x2m4p7q1w3e5r8';
const URL_HTTP = `https://svc-${HTTP_ID}.example.test/v1`;
const KEY_HTTP = 'lk_fictive';

let dir: string;
let previousConfig: string | undefined;

beforeEach(() => {
	dir = realpathSync(mkdtempSync(join(tmpdir(), 'cm-test-')));
	previousConfig = process.env.XDG_CONFIG_HOME;
	process.env.XDG_CONFIG_HOME = join(dir, 'config');
	mkdirSync(join(dir, 'project'));
	saveInstall(join(dir, 'project'), {
		appId: 7,
		appName: 'shop',
		environment: 'local',
		written: true,
		header: '# h',
		footer: '# f',
		lures: [
			{
				id: DNS_ID,
				type: 'dns',
				variables: { url: 'ARCHIVE_URL' },
				fingerprints: { url: fingerprint(URL_DNS) },
			},
			{
				id: HTTP_ID,
				type: 'http_key',
				variables: { url: 'LEDGER_URL', key: 'LEDGER_KEY' },
				fingerprints: { url: fingerprint(URL_HTTP), key: fingerprint(KEY_HTTP) },
			},
		],
	});
});

afterEach(() => {
	if (previousConfig === undefined) {
		// biome-ignore lint/performance/noDelete: an env var must be removed, not set to "undefined"
		delete process.env.XDG_CONFIG_HOME;
	} else {
		process.env.XDG_CONFIG_HOME = previousConfig;
	}
	rmSync(dir, { recursive: true, force: true });
});

const envContent = [
	'APP_KEY=base64:SECRETAPPKEY',
	'DB_PASSWORD=hunter2-secret',
	`ARCHIVE_URL=${URL_DNS}`,
	`LEDGER_URL=${URL_HTTP}`,
	`LEDGER_KEY=${KEY_HTTP}`,
	'',
].join('\n');

function setup(
	overrides: Partial<TestRunnerDeps> = {},
	sensorsPerPoll: Record<string, unknown>[] = [{ dns: reading(), http: reading() }]
) {
	writeFileSync(join(dir, 'project', '.env'), envContent);
	let poll = 0;
	const calls: string[] = [];
	const deps = {
		api: {
			createTest: vi.fn(async () => ({ id: 42, expires_at: 'x' })),
			getTest: vi.fn(async () => {
				const sensors = sensorsPerPoll[Math.min(poll++, sensorsPerPoll.length - 1)] ?? {};
				return { sensors };
			}),
		},
		cwd: join(dir, 'project'),
		resolveDns: vi.fn(async (name: string) => {
			calls.push(`dns:${name}`);
			return ['127.0.0.1'];
		}),
		fetch: vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
			calls.push(`http:${String(url)}:${JSON.stringify(init?.headers)}`);
			return new Response('no', { status: 401 });
		}) as unknown as typeof fetch,
		sleep: vi.fn(async () => {}),
		nonce: () => 'abc123',
		...overrides,
	} satisfies TestRunnerDeps;
	return { deps, calls };
}

const reading = (delay = 3) => ({ received_at: 't', delay_seconds: delay });

describe('freshDnsName / expectedSensors', () => {
	test('makes a fresh single-level dns name keeping the id at the end', () => {
		expect(freshDnsName(URL_DNS, 'abc123')).toBe('tabc123-a7f3c2e2b2d4qk6m.t.d.net');
	});

	test('expects dns for dns lures and dns plus http for http_key', () => {
		expect(expectedSensors(['dns'])).toEqual(['dns']);
		expect(expectedSensors(['dns', 'http_key'])).toEqual(['dns', 'http']);
		expect(expectedSensors(['route'])).toEqual([]);
	});

	test('nonce is 6 chars from a-z2-7', () => {
		expect(randomNonce()).toMatch(/^[a-z2-7]{6}$/);
	});
});

describe('runTest', () => {
	test('reports every sensor when all answer', async () => {
		const { deps } = setup();
		const report = await runTest({ wait: true }, deps);
		expect(report).toMatchObject({
			ok: true,
			sensors: { dns: { delaySeconds: 3 }, http: { delaySeconds: 3 } },
		});
		expect(deps.api.createTest).toHaveBeenCalledWith(7, 'local');
	});

	test('ignores an aws key in the API response', async () => {
		const { deps } = setup({}, [{ dns: reading(), http: reading(), aws: null }]);
		const report = await runTest({ wait: true }, deps);
		expect(report.ok).toBe(true);
		expect(Object.keys(report.sensors)).toEqual(['dns', 'http']);
	});

	test('reports a late sensor as failed without hiding others', async () => {
		const { deps } = setup({}, [{ dns: reading(2), http: null }]);
		const report = await runTest({ wait: true, timeoutMs: 20, intervalMs: 5 }, deps);
		expect(report.ok).toBe(false);
		expect(report.sensors.dns).toEqual({ delaySeconds: 2 });
		expect(report.sensors.http).toBeNull();
		expect(deps.sleep).toHaveBeenCalledWith(5);
	});

	test('presents the fictive key in Authorization; a 401 counts as triggered', async () => {
		const { deps, calls } = setup();
		const report = await runTest({ wait: true }, deps);
		expect(report.ok).toBe(true);
		const http = calls.find((c) => c.startsWith('http:'));
		expect(http).toContain(URL_HTTP);
		expect(http).toContain('Bearer lk_fictive');
		expect(deps.fetch).toHaveBeenCalledWith(URL_HTTP, expect.objectContaining({ method: 'GET' }));
		expect(calls).toContain('dns:tabc123-a7f3c2e2b2d4qk6m.t.d.net');
	});

	test('--no-wait returns right after triggering', async () => {
		const { deps } = setup();
		const report = await runTest({ wait: false }, deps);
		expect(deps.api.getTest).not.toHaveBeenCalled();
		expect(deps.resolveDns).toHaveBeenCalled();
		expect(report.ok).toBe(true);
	});

	test('reads lures from --env-file and never sends other values', async () => {
		const { deps, calls } = setup();
		const copy = join(dir, 'prod.env');
		writeFileSync(copy, envContent);
		writeFileSync(join(dir, 'project', '.env'), 'ARCHIVE_URL=https://wrong.example.test\n');
		await runTest({ wait: true, envFile: copy }, deps);
		const sent = JSON.stringify([
			calls,
			(deps.api.createTest as ReturnType<typeof vi.fn>).mock.calls,
			(deps.api.getTest as ReturnType<typeof vi.fn>).mock.calls,
		]);
		expect(sent).not.toContain('SECRETAPPKEY');
		expect(sent).not.toContain('hunter2');
		expect(sent).not.toContain('wrong.example');
		expect(sent).toContain('a7f3c2e2b2d4qk6m');
	});

	test('reports failure of a dns call without crashing', async () => {
		const { deps } = setup({
			resolveDns: vi.fn(async () => {
				throw Object.assign(new Error('queryA ENOTFOUND tabc123-a7f3c2e2b2d4qk6m.t.d.net'), {
					code: 'ENOTFOUND',
				});
			}),
		});
		const report = await runTest({ wait: true }, deps);
		expect(report.ok).toBe(true);
		expect(report.warnings.join('\n')).toContain('ENOTFOUND');
		expect(report.warnings.join('\n')).not.toContain('a7f3c2e2b2d4qk6m');
	});

	test('a failing http call does not crash either', async () => {
		const { deps } = setup({
			fetch: vi.fn(async () => {
				throw new Error('boom');
			}) as unknown as typeof fetch,
		});
		const report = await runTest({ wait: true }, deps);
		expect(report.warnings.length).toBe(1);
	});

	describe('http trigger retries', () => {
		const connectTimeout = () =>
			Object.assign(new TypeError('fetch failed'), {
				cause: Object.assign(new Error('x'), { code: 'UND_ERR_CONNECT_TIMEOUT' }),
			});

		test('retries connect timeouts, then waits for and reports http', async () => {
			let n = 0;
			const fetchMock = vi.fn(async () => {
				if (n++ < 2) {
					throw connectTimeout();
				}
				return new Response('no', { status: 401 });
			});
			const { deps } = setup({ fetch: fetchMock as unknown as typeof fetch }, [
				{ dns: reading(), http: null },
				{ dns: reading(), http: reading() },
			]);
			const report = await runTest({ wait: true }, deps);
			expect(fetchMock).toHaveBeenCalledTimes(3);
			expect(deps.sleep).toHaveBeenCalledWith(500);
			expect(deps.sleep).toHaveBeenCalledWith(1000);
			expect(report.ok).toBe(true);
			expect(report.sensors.http).toEqual({ delaySeconds: 3 });
		});

		test('stops waiting for http once it never connected', async () => {
			const fetchMock = vi.fn(async () => {
				throw connectTimeout();
			});
			const { deps } = setup({ fetch: fetchMock as unknown as typeof fetch }, [
				{ dns: reading(), http: null },
			]);
			const report = await runTest({ wait: true }, deps);
			expect(fetchMock).toHaveBeenCalledTimes(3);
			expect(deps.api.getTest).toHaveBeenCalledTimes(1);
			expect(report.ok).toBe(false);
			expect(report.sensors.dns).toEqual({ delaySeconds: 3 });
			expect(report.sensors.http).toBeNull();
			expect(report.warnings.join('\n')).toContain('UND_ERR_CONNECT_TIMEOUT');
		});

		test('never retries an error that may have reached the sensor', async () => {
			const fetchMock = vi.fn(async () => {
				throw Object.assign(new TypeError('fetch failed'), {
					cause: Object.assign(new Error('x'), { code: 'UND_ERR_HEADERS_TIMEOUT' }),
				});
			});
			const { deps } = setup({ fetch: fetchMock as unknown as typeof fetch });
			await runTest({ wait: true }, deps);
			expect(fetchMock).toHaveBeenCalledTimes(1);
		});
	});

	test('refuses values that are not the installed decoys, before any call', async () => {
		const { deps, calls } = setup();
		const prod = join(dir, 'prod.env');
		writeFileSync(
			prod,
			'ARCHIVE_URL=https://real-host.example.org\nLEDGER_URL=https://billing.example.org\nLEDGER_KEY=REAL_SECRET_xyz\n'
		);
		await expect(runTest({ wait: true, envFile: prod }, deps)).rejects.toBeInstanceOf(CliError);
		expect(deps.api.createTest).not.toHaveBeenCalled();
		expect(calls).toEqual([]);
	});

	test('skips only the lure whose value differs, warns by name, and fails that sensor', async () => {
		const { deps, calls } = setup();
		const mixed = join(dir, 'mixed.env');
		writeFileSync(
			mixed,
			`ARCHIVE_URL=${URL_DNS}\nLEDGER_URL=${URL_HTTP}\nLEDGER_KEY=REAL_SECRET_xyz\n`
		);
		const report = await runTest({ wait: false, envFile: mixed }, deps);
		expect(calls.filter((c) => c.startsWith('http:'))).toEqual([]);
		expect(calls.some((c) => c.startsWith('dns:'))).toBe(true);
		expect(JSON.stringify(calls)).not.toContain('REAL_SECRET');
		expect(report.ok).toBe(false);
		expect(report.sensors.http).toBeNull();
		expect(report.warnings.join('\n')).toContain('LEDGER_KEY');
		expect(report.warnings.join('\n')).not.toContain('REAL_SECRET');
	});

	test('refuses a url whose first label does not end with the lure id', async () => {
		const { deps, calls } = setup();
		const swapped = 'https://someone-else.example.org/v1';
		saveInstall(join(dir, 'project'), {
			appId: 7,
			appName: 'shop',
			environment: 'local',
			written: true,
			header: '# h',
			footer: '# f',
			lures: [
				{
					id: HTTP_ID,
					type: 'http_key',
					variables: { url: 'LEDGER_URL', key: 'LEDGER_KEY' },
					fingerprints: { url: fingerprint(swapped), key: fingerprint(KEY_HTTP) },
				},
			],
		});
		writeFileSync(join(dir, 'project', '.env'), `LEDGER_URL=${swapped}\nLEDGER_KEY=${KEY_HTTP}\n`);
		await expect(runTest({ wait: false }, deps)).rejects.toBeInstanceOf(CliError);
		expect(calls).toEqual([]);
		expect(deps.api.createTest).not.toHaveBeenCalled();
	});

	test('an install without fingerprints asks to reinstall', async () => {
		const { deps } = setup();
		saveInstall(join(dir, 'project'), {
			appId: 7,
			appName: 'shop',
			environment: 'local',
			written: true,
			header: '# h',
			footer: '# f',
			lures: [{ id: DNS_ID, type: 'dns', variables: { url: 'ARCHIVE_URL' } }],
		});
		await expect(runTest({ wait: false }, deps)).rejects.toThrow(/reinstall|uninstall/);
		expect(deps.resolveDns).not.toHaveBeenCalled();
	});

	test.each([
		['without decoys', 'APP_KEY=x\n'],
		['missing', null],
	])('a printed install whose project .env is %s asks for --env-file', async (_label, content) => {
		const { deps } = setup();
		saveInstall(join(dir, 'project'), {
			appId: 7,
			appName: 'shop',
			environment: 'production',
			written: false,
			header: '# h',
			footer: '# f',
			lures: [
				{
					id: DNS_ID,
					type: 'dns',
					variables: { url: 'ARCHIVE_URL' },
					fingerprints: { url: fingerprint(URL_DNS) },
				},
			],
		});
		if (content === null) {
			rmSync(join(dir, 'project', '.env'));
		} else {
			writeFileSync(join(dir, 'project', '.env'), content);
		}
		await expect(runTest({ wait: false, environment: 'production' }, deps)).rejects.toThrow(
			'--env-file <copy of the server .env>'
		);
		expect(deps.api.createTest).not.toHaveBeenCalled();
	});

	test('fails before any API call without install or lure values', async () => {
		const { deps } = setup();
		writeFileSync(join(dir, 'project', '.env'), 'APP_KEY=x\n');
		await expect(runTest({ wait: true }, deps)).rejects.toBeInstanceOf(CliError);
		expect(deps.api.createTest).not.toHaveBeenCalled();

		const other = join(dir, 'other');
		mkdirSync(other);
		await expect(runTest({ wait: true }, { ...deps, cwd: other })).rejects.toThrow(/init/);
	});
});
