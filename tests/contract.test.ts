import { mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync } from 'node:fs';
import { writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { ApiClient } from '../src/core/api-client.js';
import { install } from '../src/core/install.js';
import { snippets } from '../src/core/snippets.js';
import { buildStatus } from '../src/core/status.js';
import { runTest } from '../src/core/test-runner.js';
import { findRemoteInstall, revokeRemote, uninstall } from '../src/core/uninstall.js';

const MARKER = 'REAL_SECRET_DO_NOT_SEND_7f3a';

/** Body fields each route may carry. Never widen this list to make a test pass. */
const ALLOWED: Record<string, string[]> = {
	'POST /v1/apps': ['name'],
	'POST /v1/apps/:id/lures': ['environment', 'profile', 'types'],
	'POST /v1/apps/:id/lures/:batch/confirm': ['variables'],
	'POST /v1/apps/:id/app-token': ['environment'],
	'POST /v1/apps/:id/tests': ['environment'],
	// Routes below carry no body at all.
	'GET /v1/apps/:id/status': [],
	'DELETE /v1/apps/:id/environments/:env/lures': [],
	'GET /v1/tests/:id': [],
};

/** Query keys each route may carry. */
const ALLOWED_QUERY: Record<string, string[]> = {
	'GET /v1/apps/:id/status': ['environment'],
};

const DNS_ID = 'a7f3c2e2b2d4qk6m';
const HTTP_ID = 'k9x2m4p7q1w3e5r8';
const DNS_URL = `https://s3-eu-${DNS_ID}.t.d.net`;
const HTTP_URL = `https://svc-${HTTP_ID}.example.test/v1`;
/** Names that exist in the .env but are never proposed by the API. */
const ENV_ONLY_NAMES = [
	'APP_KEY',
	'DB_PASSWORD',
	'AWS_SECRET_ACCESS_KEY',
	'ARCHIVE_URL_OLD',
	'ARCHIVE_ENDPOINT_URL',
	'LEDGER_KEY_PROD',
	'LEDGER_API_KEY',
	'LEDGER_TOKEN',
	'REPORT_API_TOKEN',
	'CANARYMARK_TOKEN',
	'SECRET',
	'QUOTED',
];
const LURE_CANDIDATES = [
	'ARCHIVE_URL',
	'ARCHIVE_ENDPOINT',
	'LEDGER_URL',
	'LEDGER_BASE_URL',
	'LEDGER_KEY',
	'LEDGER_SECRET',
];
const HTTP_KEY = 'lk_fictive_0123456789';
const LURE_VALUES = [DNS_URL, HTTP_URL, HTTP_KEY];
const APP_TOKEN = 'cm_app_token_fictive';

type Call = { key: string; url: string; headers: Record<string, string>; body: string | undefined };

let dir: string;
let project: string;
let previousConfig: string | undefined;

beforeEach(() => {
	dir = realpathSync(mkdtempSync(join(tmpdir(), 'cm-contract-')));
	previousConfig = process.env.XDG_CONFIG_HOME;
	process.env.XDG_CONFIG_HOME = join(dir, 'config');
	project = join(dir, 'project');
	mkdirSync(project);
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

/** A .env full of the marker, under many names, including ones close to the API candidates. */
function writeEnv(): void {
	const names = [
		'APP_KEY',
		'DB_PASSWORD',
		'AWS_SECRET_ACCESS_KEY',
		'ARCHIVE_URL',
		'ARCHIVE_URL_OLD',
		'ARCHIVE_ENDPOINT_URL',
		'LEDGER_URL',
		'LEDGER_KEY_PROD',
		'LEDGER_API_KEY',
		'LEDGER_TOKEN',
		'REPORT_TOKEN',
		'REPORT_API_TOKEN',
		'CANARYMARK_TOKEN',
		'SECRET',
	];
	writeFileSync(
		join(project, '.env'),
		`${names.map((n) => `${n}=${MARKER}`).join('\n')}\nQUOTED="${MARKER}"\n`
	);
	writeFileSync(join(project, '.env.example'), `${names.map((n) => `${n}=`).join('\n')}\n`);
}

function normalise(method: string, rawUrl: string): string {
	const { pathname } = new URL(rawUrl);
	const path = pathname
		.replace(/^\/v1\/apps\/\d+/, '/v1/apps/:id')
		.replace(/\/lures\/[^/]+\/confirm$/, '/lures/:batch/confirm')
		.replace(/\/environments\/[^/]+\/lures$/, '/environments/:env/lures')
		.replace(/^\/v1\/tests\/\d+$/, '/v1/tests/:id');
	return `${method} ${path}`;
}

const json = (data: unknown, status = 200) =>
	new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json' } });

/** A fake API answering with the real response shapes, recording every request it gets. */
function fakeApi() {
	const calls: Call[] = [];
	let batch = 0;
	const fetchImpl: typeof fetch = async (input, init) => {
		const method = init?.method ?? 'GET';
		const url = String(input);
		calls.push({
			key: normalise(method, url),
			url,
			headers: { ...(init?.headers as Record<string, string>) },
			body: init?.body === undefined ? undefined : String(init.body),
		});
		const { pathname } = new URL(url);
		if (method === 'POST' && pathname === '/v1/apps') {
			return json({ id: 7, name: 'shop' }, 201);
		}
		if (method === 'POST' && /\/lures$/.test(pathname)) {
			batch += 1;
			return json({
				batch_id: `batch-${batch}`,
				block: { header: '# Legacy archive settings', footer: '# End legacy archive' },
				lures: [
					{
						id: DNS_ID,
						type: 'dns',
						variables: [
							{ role: 'url', candidates: ['ARCHIVE_URL', 'ARCHIVE_ENDPOINT'], value: DNS_URL },
						],
					},
					{
						id: HTTP_ID,
						type: 'http_key',
						variables: [
							{ role: 'url', candidates: ['LEDGER_URL', 'LEDGER_BASE_URL'], value: HTTP_URL },
							{ role: 'key', candidates: ['LEDGER_KEY', 'LEDGER_SECRET'], value: HTTP_KEY },
						],
					},
					// v1 lure: the CLI must drop it
					{ id: 'l3', type: 'aws', variables: [] },
				],
			});
		}
		if (method === 'POST' && /\/confirm$/.test(pathname)) {
			return json({ presence: 'declared' });
		}
		if (method === 'GET' && /\/status$/.test(pathname)) {
			return json({
				presence: 'declared',
				verified_at: null,
				last_event_at: null,
				lures: [
					{ id: DNS_ID, type: 'dns', state: 'armed', variables: {} },
					{ id: HTTP_ID, type: 'http_key', state: 'armed', variables: {} },
				],
			});
		}
		if (method === 'POST' && /\/app-token$/.test(pathname)) {
			return json({
				token: APP_TOKEN,
				candidates: ['REPORT_TOKEN', 'REPORT_HITS_TOKEN'],
				hits_url: 'https://api.example.test/v1/apps/7/hits',
				routes: ['/backup.sql'],
			});
		}
		if (method === 'POST' && /\/tests$/.test(pathname)) {
			return json({ id: 42, expires_at: '2026-12-05T10:00:00Z' }, 201);
		}
		if (method === 'GET' && pathname === '/v1/tests/42') {
			return json({
				sensors: {
					dns: { received_at: 'x', delay_seconds: 2 },
					http: { received_at: 'x', delay_seconds: 3 },
					aws: null,
				},
			});
		}
		if (method === 'DELETE') {
			return new Response(null, { status: 204 });
		}
		return json({ error: { message: 'unexpected route' } }, 500);
	};
	return { calls, api: new ApiClient('https://api.example.test', 'cm_login_token', fetchImpl) };
}

/** Every call goes to an allowed route, with allowed fields only, and carries no secret. */
function checkCalls(calls: Call[]): void {
	for (const call of calls) {
		const allowed = ALLOWED[call.key];
		expect(allowed, `unexpected API call: ${call.key}`).toBeDefined();
		expect(call.url).not.toContain(MARKER);
		const queryKeys = [...new URL(call.url).searchParams.keys()];
		for (const key of queryKeys) {
			expect(ALLOWED_QUERY[call.key] ?? [], `${call.key} sent query key "${key}"`).toContain(key);
		}
		for (const name of ENV_ONLY_NAMES) {
			expect(call.url).not.toContain(name);
			expect(call.body ?? '').not.toContain(name);
		}
		expect(JSON.stringify(call.headers)).not.toContain(MARKER);
		if (call.body === undefined) {
			expect(allowed, `${call.key} should carry a body`).toEqual([]);
			continue;
		}
		expect(call.body).not.toContain(MARKER);
		const fields = Object.keys(JSON.parse(call.body) as Record<string, unknown>);
		for (const field of fields) {
			expect(allowed, `${call.key} sent unexpected field "${field}"`).toContain(field);
		}
	}
}

const baseOpts = {
	app: 'shop',
	types: ['dns', 'http_key'] as ('dns' | 'http_key')[],
	print: false,
	format: 'dotenv' as const,
	productionHost: 'other' as const,
};

describe('the no-secrets contract', () => {
	test('every command sends only allowed fields and never file content', async () => {
		writeEnv();
		const { api, calls } = fakeApi();

		await install({ ...baseOpts, environment: 'local' }, { api, cwd: project });
		await install({ ...baseOpts, environment: 'production', print: true }, { api, cwd: project });
		await buildStatus({ environment: 'local' }, { api, cwd: project });
		await buildStatus({ environment: 'production' }, { api, cwd: project });
		await snippets({ environment: 'local' }, { api, cwd: project });
		await snippets({ environment: 'production' }, { api, cwd: project });
		// Re-issuing (after confirmation) and --print-only stay inside the same contract.
		await snippets({ environment: 'local', replaceToken: true }, { api, cwd: project });
		await snippets({ environment: 'production', printOnly: true }, { api, cwd: project });
		await runTest(
			{ wait: false },
			{ api, cwd: project, resolveDns: async () => [], fetch: async () => new Response('ok') }
		);
		await runTest(
			{ wait: true, intervalMs: 1 },
			{
				api,
				cwd: project,
				resolveDns: async () => [],
				fetch: async () => new Response('ok'),
				sleep: async () => {},
			}
		);
		await uninstall({ environment: 'production' }, { api, cwd: project });
		await uninstall({ environment: 'local' }, { api, cwd: project });

		const seen = new Set(calls.map((c) => c.key));
		for (const key of Object.keys(ALLOWED)) {
			expect(seen, `route never exercised: ${key}`).toContain(key);
		}
		checkCalls(calls);

		// Confirm carries variable names only, never the values of the lures.
		const confirms = calls.filter((c) => c.key.endsWith('/confirm'));
		expect(confirms.length).toBe(2);
		for (const call of confirms) {
			const sent = (
				JSON.parse(call.body as string) as { variables: Record<string, Record<string, string>> }
			).variables;
			for (const roles of Object.values(sent)) {
				for (const name of Object.values(roles)) {
					expect(LURE_CANDIDATES, `"${name}" is not an API candidate`).toContain(name);
				}
			}
			for (const value of [...LURE_VALUES, MARKER]) {
				expect(call.body).not.toContain(value);
			}
		}
		// The local state never keeps a lure value or a secret.
		const stateDir = join(dir, 'config', 'canarymark');
		for (const file of readdirSync(stateDir)) {
			const content = readFileSync(join(stateDir, file), 'utf8');
			expect(content).not.toContain(MARKER);
			for (const value of [...LURE_VALUES, APP_TOKEN]) {
				expect(content).not.toContain(value);
			}
		}
	});

	test('the recovery paths of uninstall stay inside the contract', async () => {
		writeEnv();
		const { api, calls } = fakeApi();
		await install({ ...baseOpts, environment: 'local' }, { api, cwd: project });
		// The block is lost: the .env is back to the real secrets only.
		writeEnv();
		const before = calls.length;
		await uninstall({ environment: 'local', force: true }, { api, cwd: project });
		// The state is lost too: revoke by app name.
		const found = await findRemoteInstall({ app: 'shop', environment: 'local' }, { api });
		await revokeRemote({ appId: found.appId, environment: 'local' }, { api });

		const recovery = calls.slice(before);
		expect(recovery.map((c) => c.key)).toEqual([
			'DELETE /v1/apps/:id/environments/:env/lures',
			'POST /v1/apps',
			'GET /v1/apps/:id/status',
			'DELETE /v1/apps/:id/environments/:env/lures',
		]);
		expect(JSON.parse(recovery[1]?.body as string)).toEqual({ name: 'shop' });
		checkCalls(calls);
		expect(readFileSync(join(project, '.env'), 'utf8')).toContain(`QUOTED="${MARKER}"`);
	});

	test('sensors only receive lure values', async () => {
		writeEnv();
		const { api } = fakeApi();
		await install({ ...baseOpts, environment: 'local' }, { api, cwd: project });

		const dnsNames: string[] = [];
		const requests: { url: string; headers: unknown; init: unknown }[] = [];
		await runTest(
			{ wait: false },
			{
				api,
				cwd: project,
				resolveDns: async (name) => {
					dnsNames.push(name);
					return [];
				},
				fetch: async (input, init) => {
					requests.push({ url: String(input), headers: init?.headers, init });
					return new Response('ok');
				},
			}
		);

		expect(dnsNames.length).toBeGreaterThan(0);
		for (const name of dnsNames) {
			expect(name).not.toContain(MARKER);
			// a fresh label in front of a zone that comes from a lure
			expect(name).toMatch(/^t[a-z2-7]{6}-[a-z0-9]+\.t\.d\.net$/);
		}
		expect(requests).toHaveLength(1);
		const [request] = requests;
		expect(request?.url).toBe(HTTP_URL);
		expect(request?.headers).toEqual({ Authorization: `Bearer ${HTTP_KEY}` });
		expect(JSON.stringify(request)).not.toContain(MARKER);
		expect((request?.init as { body?: unknown }).body).toBeUndefined();
	});

	test('test --env-file never sends a value that is not the installed decoy', async () => {
		writeEnv();
		const { api, calls } = fakeApi();
		await install({ ...baseOpts, environment: 'production', print: true }, { api, cwd: project });
		// The block was never pasted: the lure names hold real values.
		const prod = join(dir, 'production.env');
		writeFileSync(
			prod,
			[
				`ARCHIVE_URL=${MARKER}`,
				`LEDGER_URL=https://${MARKER.toLowerCase()}.example.org`,
				`LEDGER_KEY=${MARKER}`,
				`APP_KEY=${MARKER}`,
			].join('\n')
		);
		const sensorCalls: string[] = [];
		const before = calls.length;
		await expect(
			runTest(
				{ wait: false, envFile: prod, environment: 'production' },
				{
					api,
					cwd: project,
					resolveDns: async (name) => {
						sensorCalls.push(`dns:${name}`);
						return [];
					},
					fetch: async (input, init) => {
						sensorCalls.push(`http:${String(input)}:${JSON.stringify(init)}`);
						return new Response('ok');
					},
				}
			)
		).rejects.toThrow(/Nothing was sent/);
		expect(sensorCalls).toEqual([]);
		expect(calls.length).toBe(before);
		expect(JSON.stringify(calls)).not.toContain(MARKER);
		expect(JSON.stringify(calls)).not.toContain(MARKER.toLowerCase());
	});

	test('only ApiClient calls the API', () => {
		const files: string[] = [];
		const walk = (d: string) => {
			for (const entry of readdirSync(d, { withFileTypes: true })) {
				const path = join(d, entry.name);
				if (entry.isDirectory()) {
					walk(path);
				} else if (path.endsWith('.ts')) {
					files.push(path);
				}
			}
		};
		walk(join(import.meta.dirname, '..', 'src'));
		expect(files.length).toBeGreaterThan(5);

		const rel = (f: string) => f.slice(join(import.meta.dirname, '..', 'src').length + 1);
		for (const file of files) {
			if (rel(file) !== join('core', 'api-client.ts')) {
				const content = readFileSync(file, 'utf8');
				expect(content, `${rel(file)} mentions the API URL`).not.toContain('CANARYMARK_API_URL');
				expect(content, `${rel(file)} imports an HTTP library`).not.toMatch(
					/from ['"](node:)?https?['"]|undici|axios|node-fetch|XMLHttpRequest/
				);
			}
		}

		// `fetch` outside api-client.ts: only the sensor call of the test runner, nothing else.
		const fetchLines: string[] = [];
		for (const file of files) {
			if (rel(file) === join('core', 'api-client.ts')) {
				continue;
			}
			for (const line of readFileSync(file, 'utf8').split('\n')) {
				if (/\bfetch\b/.test(line)) {
					fetchLines.push(`${rel(file)}: ${line.trim()}`);
				}
			}
		}
		expect(fetchLines.sort()).toEqual(
			[
				`${join('core', 'test-runner.ts')}: fetch?: typeof fetch;`,
				`${join('core', 'test-runner.ts')}: await (deps.fetch ?? fetch)(httpUrl, {`,
			].sort()
		);
	});
});
