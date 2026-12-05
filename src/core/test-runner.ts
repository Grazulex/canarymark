import { randomInt } from 'node:crypto';
import { resolve4 } from 'node:dns/promises';
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { detectProfile } from '../profiles/index.js';
import { CliError } from '../utils/errors.js';
import type { ApiClient, EnvironmentType } from './api-client.js';
import { readLureValues } from './env-file.js';
import { type LureKind, getInstall } from './state.js';

export type Sensor = 'dns' | 'http';

export type TestReport = {
	sensors: Partial<Record<Sensor, { delaySeconds: number } | null>>;
	ok: boolean;
	/** Non-fatal trouble while triggering. Never contains a lure value. */
	warnings: string[];
};

export type TestOptions = {
	envFile?: string;
	wait: boolean;
	environment?: EnvironmentType;
	timeoutMs?: number;
	intervalMs?: number;
};

export type TestRunnerDeps = {
	api: Pick<ApiClient, 'createTest' | 'getTest'>;
	cwd: string;
	resolveDns?: (name: string) => Promise<unknown>;
	fetch?: typeof fetch;
	sleep?: (ms: number) => Promise<void>;
	nonce?: () => string;
};

const ALPHABET = 'abcdefghijklmnopqrstuvwxyz234567';
const DEFAULT_TIMEOUT_MS = 20 * 60 * 1000;
const DEFAULT_INTERVAL_MS = 5000;
const HTTP_TIMEOUT_MS = 15000;

export function randomNonce(): string {
	let out = '';
	for (let i = 0; i < 6; i++) {
		out += ALPHABET[randomInt(ALPHABET.length)];
	}
	return out;
}

/**
 * `<kind>-<id>.<zone>` becomes `t<nonce>-<id>.<zone>`: a single fresh label (so no resolver cache
 * answers for us) with the lure id kept at the end, where the sensor reads it.
 */
export function freshDnsName(url: string, nonce: string): string {
	const host = new URL(url).hostname;
	const dot = host.indexOf('.');
	const first = dot === -1 ? host : host.slice(0, dot);
	const rest = dot === -1 ? '' : host.slice(dot);
	const dash = first.lastIndexOf('-');
	const id = dash === -1 ? first : first.slice(dash + 1);
	return `t${nonce}-${id}${rest}`;
}

export function expectedSensors(types: LureKind[]): Sensor[] {
	const sensors: Sensor[] = [];
	if (types.includes('dns') || types.includes('http_key')) {
		sensors.push('dns');
	}
	if (types.includes('http_key')) {
		sensors.push('http');
	}
	return sensors;
}

const realSleep = (ms: number) => new Promise<void>((done) => setTimeout(done, ms));

function describeFailure(label: string, error: unknown): string {
	// Only the error code: the message of a network error contains the host, i.e. a lure value.
	const code = (error as NodeJS.ErrnoException | undefined)?.code;
	return `${label} call failed (${typeof code === 'string' ? code : 'error'}); the sensor may still have seen it.`;
}

export async function runTest(opts: TestOptions, deps: TestRunnerDeps): Promise<TestReport> {
	const environment = opts.environment ?? 'local';
	const project = realpathSync(deps.cwd);
	// Read first: no install or no lure value must fail before any API call.
	const state = getInstall(project, environment);
	if (!state) {
		throw new CliError(
			`No CanaryMark install found for ${environment} in ${project}. Run \`canarymark init\` first.`
		);
	}

	const envPath = opts.envFile ?? join(project, detectProfile(project).targets.env);
	if (!existsSync(envPath)) {
		throw new CliError(`${envPath} does not exist.`);
	}
	const content = readFileSync(envPath, 'utf8');

	const dnsLure = state.lures.find((l) => l.type === 'dns');
	const httpLure = state.lures.find((l) => l.type === 'http_key');
	const wanted = [dnsLure?.variables.url, httpLure?.variables.url, httpLure?.variables.key].filter(
		(n): n is string => typeof n === 'string'
	);
	// Only the installed variable names are ever read: nothing else in the file is touched.
	const values = readLureValues(content, wanted);
	const value = (name: string | undefined): string | undefined => {
		const v = name === undefined ? undefined : values.get(name);
		return v === undefined || v === '' ? undefined : v;
	};
	for (const name of wanted) {
		if (value(name) === undefined) {
			throw new CliError(`${name} is missing or empty in ${envPath}. Is the decoy block there?`);
		}
	}

	const expected = expectedSensors(state.lures.map((l) => l.type));
	if (expected.length === 0) {
		throw new CliError('This install has no lure that a test can trigger.');
	}

	const test = await deps.api.createTest(state.appId, environment);
	const warnings: string[] = [];

	const dnsUrl = value(dnsLure?.variables.url) ?? value(httpLure?.variables.url);
	if (dnsUrl !== undefined) {
		const name = freshDnsName(dnsUrl, (deps.nonce ?? randomNonce)());
		try {
			await (deps.resolveDns ?? resolve4)(name);
		} catch (error) {
			// NXDOMAIN and friends: the query still reached the sensor.
			warnings.push(describeFailure('DNS', error));
		}
	}

	const httpUrl = value(httpLure?.variables.url);
	const httpKey = value(httpLure?.variables.key);
	if (httpUrl !== undefined && httpKey !== undefined) {
		try {
			await (deps.fetch ?? fetch)(httpUrl, {
				method: 'GET',
				headers: { Authorization: `Bearer ${httpKey}` },
				redirect: 'manual',
				signal: AbortSignal.timeout(HTTP_TIMEOUT_MS),
			});
		} catch (error) {
			warnings.push(describeFailure('HTTP', error));
		}
	}

	const sensors: TestReport['sensors'] = Object.fromEntries(expected.map((s) => [s, null]));
	if (!opts.wait) {
		return { sensors, ok: true, warnings };
	}

	const timeout = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS;
	const interval = opts.intervalMs ?? DEFAULT_INTERVAL_MS;
	const sleep = deps.sleep ?? realSleep;
	let elapsed = 0;
	for (;;) {
		const result = await deps.api.getTest(test.id);
		for (const sensor of expected) {
			const reading = result.sensors[sensor];
			if (reading) {
				sensors[sensor] = { delaySeconds: reading.delay_seconds };
			}
		}
		if (expected.every((s) => sensors[s]) || elapsed >= timeout) {
			break;
		}
		await sleep(interval);
		elapsed += interval;
	}
	return { sensors, ok: expected.every((s) => sensors[s]), warnings };
}
