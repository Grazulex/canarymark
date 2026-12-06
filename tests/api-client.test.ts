import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { ApiClient, DEFAULT_API_URL, apiFromEnv, apiUrlFromEnv } from '../src/core/api-client.js';
import { writeToken } from '../src/core/credentials.js';
import { CliError } from '../src/utils/errors.js';

type Call = { url: string; init: RequestInit };

function fakeFetch(status: number, body: unknown, calls: Call[] = []): typeof fetch {
	return (async (url: string | URL | Request, init?: RequestInit) => {
		calls.push({ url: String(url), init: init ?? {} });
		return new Response(body === null ? null : JSON.stringify(body), {
			status,
			headers: { 'Content-Type': 'application/json' },
		});
	}) as typeof fetch;
}

function connectError(code: string): TypeError {
	return new TypeError('fetch failed', { cause: Object.assign(new Error(code), { code }) });
}

function scriptedFetch(steps: (Error | Response)[], calls: Call[] = []): typeof fetch {
	let i = 0;
	return (async (url: string | URL | Request, init?: RequestInit) => {
		calls.push({ url: String(url), init: init ?? {} });
		const step = steps[Math.min(i++, steps.length - 1)] as Error | Response;
		if (step instanceof Error) {
			throw step;
		}
		return step.clone();
	}) as typeof fetch;
}

const json = (status: number, body: unknown) =>
	new Response(JSON.stringify(body), {
		status,
		headers: { 'Content-Type': 'application/json' },
	});

describe('ApiClient connection retries', () => {
	const waits: number[] = [];
	const sleep = async (ms: number) => {
		waits.push(ms);
	};
	beforeEach(() => {
		waits.length = 0;
	});

	test('retries a connect timeout twice, then succeeds', async () => {
		const calls: Call[] = [];
		const fetchImpl = scriptedFetch(
			[
				connectError('UND_ERR_CONNECT_TIMEOUT'),
				connectError('UND_ERR_CONNECT_TIMEOUT'),
				json(200, { id: 1, name: 'a' }),
			],
			calls
		);
		const api = new ApiClient('https://x', 't', fetchImpl, sleep);
		await expect(api.ensureApp('a')).resolves.toEqual({ id: 1, name: 'a' });
		expect(calls).toHaveLength(3);
		expect(waits).toEqual([500, 1000]);
	});

	test.each(['ECONNREFUSED', 'EAI_AGAIN', 'ENETUNREACH', 'EHOSTUNREACH'])(
		'retries %s',
		async (code) => {
			const calls: Call[] = [];
			const fetchImpl = scriptedFetch([connectError(code), json(200, { id: 1, name: 'a' })], calls);
			const api = new ApiClient('https://x', 't', fetchImpl, sleep);
			await api.ensureApp('a');
			expect(calls).toHaveLength(2);
		}
	);

	test('gives up after three attempts with the usual error', async () => {
		const calls: Call[] = [];
		const api = new ApiClient(
			'https://x',
			't',
			scriptedFetch([connectError('UND_ERR_CONNECT_TIMEOUT')], calls),
			sleep
		);
		const error = await api.ensureApp('a').catch((e) => e);
		expect(error).toBeInstanceOf(CliError);
		expect(error.message).toBe(
			'Could not reach the CanaryMark API at https://x. Check your connection.'
		);
		expect(calls).toHaveLength(3);
	});

	test.each(['UND_ERR_HEADERS_TIMEOUT', 'UND_ERR_SOCKET', 'ECONNRESET'])(
		'never retries a POST that may have been sent (%s)',
		async (code) => {
			const calls: Call[] = [];
			const api = new ApiClient(
				'https://x',
				't',
				scriptedFetch([connectError(code)], calls),
				sleep
			);
			await expect(api.ensureApp('a')).rejects.toBeInstanceOf(CliError);
			expect(calls).toHaveLength(1);
		}
	);

	test('does not retry an HTTP 503', async () => {
		const calls: Call[] = [];
		const api = new ApiClient(
			'https://x',
			't',
			scriptedFetch([json(503, { error: { message: 'down' } })], calls),
			sleep
		);
		await expect(api.ensureApp('a')).rejects.toThrow('down');
		expect(calls).toHaveLength(1);
	});
});

describe('ApiClient', () => {
	test('maps a 402 to a CliError with the API message', async () => {
		const api = new ApiClient(
			'https://x',
			't',
			fakeFetch(402, { error: { code: 'quota_exceeded', message: 'Quota' } })
		);
		await expect(api.ensureApp('a')).rejects.toThrow('Quota');
		await expect(api.ensureApp('a')).rejects.toBeInstanceOf(CliError);
	});

	test('wraps a network failure without a stack trace', async () => {
		const failing = (async () => {
			throw new TypeError('fetch failed');
		}) as typeof fetch;
		const api = new ApiClient('https://x', 't', failing);
		const error = await api.ensureApp('a').catch((e) => e);
		expect(error).toBeInstanceOf(CliError);
		expect(error.message).toContain('https://x');
	});

	test('falls back to a generic message on a non-JSON error body', async () => {
		const fetchImpl = (async () => new Response('<html>', { status: 502 })) as typeof fetch;
		const api = new ApiClient('https://x', 't', fetchImpl);
		await expect(api.ensureApp('a')).rejects.toThrow('502');
	});

	test('sends the bearer token and the JSON body to /v1/apps', async () => {
		const calls: Call[] = [];
		const api = new ApiClient('https://x/', 'tok', fakeFetch(201, { id: 7, name: 'a' }, calls));
		await expect(api.ensureApp('a')).resolves.toEqual({ id: 7, name: 'a' });
		expect(calls[0].url).toBe('https://x/v1/apps');
		expect(calls[0].init.method).toBe('POST');
		expect(new Headers(calls[0].init.headers).get('Authorization')).toBe('Bearer tok');
		expect(JSON.parse(String(calls[0].init.body))).toEqual({ name: 'a' });
	});

	test('creates lures and drops any aws lure from the response', async () => {
		const calls: Call[] = [];
		const body = {
			batch_id: '3',
			block: { header: 'h', footer: 'f' },
			lures: [
				{ id: 'a', type: 'dns', variables: [{ role: 'url', candidates: ['X'], value: 'v' }] },
				{ id: 'b', type: 'aws', variables: [] },
			],
		};
		const api = new ApiClient('https://x', 't', fakeFetch(201, body, calls));
		const batch = await api.createLures(7, {
			environment: 'local',
			profile: 'laravel',
			types: ['dns', 'http_key'],
		});
		expect(batch.lures.map((l) => l.id)).toEqual(['a']);
		expect(calls[0].url).toBe('https://x/v1/apps/7/lures');
		expect(JSON.parse(String(calls[0].init.body))).toEqual({
			environment: 'local',
			profile: 'laravel',
			types: ['dns', 'http_key'],
		});
	});

	test('confirms a batch', async () => {
		const calls: Call[] = [];
		const api = new ApiClient('https://x', 't', fakeFetch(200, { presence: 'declared' }, calls));
		const vars = { a: { url: 'DB_URL' } };
		await expect(api.confirmLures(7, '3', vars)).resolves.toEqual({ presence: 'declared' });
		expect(calls[0].url).toBe('https://x/v1/apps/7/lures/3/confirm');
		expect(JSON.parse(String(calls[0].init.body))).toEqual({ variables: vars });
	});

	test('reads status with the environment as query, ignoring aws lures', async () => {
		const calls: Call[] = [];
		const body = {
			presence: 'declared',
			verified_at: null,
			last_event_at: null,
			lures: [
				{ id: 'a', type: 'dns', state: 'active', variables: { url: 'X' } },
				{ id: 'b', type: 'aws', state: 'active', variables: {} },
			],
		};
		const api = new ApiClient('https://x', 't', fakeFetch(200, body, calls));
		const status = await api.status(7, 'staging');
		expect(status.lures).toHaveLength(1);
		expect(calls[0].url).toBe('https://x/v1/apps/7/status?environment=staging');
		expect(calls[0].init.method).toBe('GET');
	});

	test('creates an app token', async () => {
		const calls: Call[] = [];
		const body = { token: 'T', candidates: ['a'], hits_url: 'u', routes: ['/x'] };
		const api = new ApiClient('https://x', 't', fakeFetch(201, body, calls));
		await expect(api.createAppToken(7, 'production')).resolves.toEqual(body);
		expect(calls[0].url).toBe('https://x/v1/apps/7/app-token');
	});

	test('revokes lures with a DELETE and tolerates 204', async () => {
		const calls: Call[] = [];
		const api = new ApiClient('https://x', 't', fakeFetch(204, null, calls));
		await expect(api.revokeLures(7, 'local')).resolves.toBeUndefined();
		expect(calls[0].url).toBe('https://x/v1/apps/7/environments/local/lures');
		expect(calls[0].init.method).toBe('DELETE');
	});

	test('creates and reads a sensor test, ignoring the aws sensor', async () => {
		const calls: Call[] = [];
		const created = new ApiClient(
			'https://x',
			't',
			fakeFetch(201, { id: 9, expires_at: 'z' }, calls)
		);
		await expect(created.createTest(7, 'local')).resolves.toEqual({ id: 9, expires_at: 'z' });
		expect(calls[0].url).toBe('https://x/v1/apps/7/tests');

		const body = {
			sensors: { dns: { received_at: 'r', delay_seconds: 2 }, http: null, aws: null },
		};
		const read = new ApiClient('https://x', 't', fakeFetch(200, body, calls));
		const result = await read.getTest(9);
		expect(result.sensors).toEqual({ dns: { received_at: 'r', delay_seconds: 2 }, http: null });
		expect(calls[1].url).toBe('https://x/v1/tests/9');
	});
});

describe('apiFromEnv', () => {
	let dir: string;
	const saved = { xdg: process.env.XDG_CONFIG_HOME, url: process.env.CANARYMARK_API_URL };

	beforeEach(() => {
		dir = mkdtempSync(join(tmpdir(), 'canarymark-'));
		process.env.XDG_CONFIG_HOME = dir;
	});

	afterEach(() => {
		process.env.XDG_CONFIG_HOME = saved.xdg;
		if (saved.url === undefined) {
			// biome-ignore lint/performance/noDelete: assigning undefined would store the string "undefined"
			delete process.env.CANARYMARK_API_URL;
		} else {
			process.env.CANARYMARK_API_URL = saved.url;
		}
		rmSync(dir, { recursive: true, force: true });
	});

	test('uses the hosted API when CANARYMARK_API_URL is missing or blank', () => {
		// biome-ignore lint/performance/noDelete: assigning undefined would store the string "undefined"
		delete process.env.CANARYMARK_API_URL;
		expect(apiUrlFromEnv()).toBe('https://canarymark.dev');
		process.env.CANARYMARK_API_URL = '  ';
		expect(apiUrlFromEnv()).toBe(DEFAULT_API_URL);
	});

	test('lets CANARYMARK_API_URL override the hosted API', () => {
		process.env.CANARYMARK_API_URL = 'http://127.0.0.1:8000';
		expect(apiUrlFromEnv()).toBe('http://127.0.0.1:8000');
	});

	test('fails clearly when there is no token', () => {
		process.env.CANARYMARK_API_URL = 'https://x';
		expect(() => apiFromEnv()).toThrow('login');
	});

	test('builds a client when both are present', () => {
		process.env.CANARYMARK_API_URL = 'https://x';
		writeToken('t');
		expect(apiFromEnv()).toBeInstanceOf(ApiClient);
	});
});
