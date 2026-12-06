import { randomInt } from 'node:crypto';
import { resolve4 } from 'node:dns/promises';
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { detectProfile } from '../profiles/index.js';
import { CliError } from '../utils/errors.js';
import {
	type ApiClient,
	type EnvironmentType,
	RETRY_DELAYS_MS,
	isConnectPhaseError,
} from './api-client.js';
import { readLureValues } from './env-file.js';
import { type LureKind, fingerprint, getInstall } from './state.js';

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

function urlEndsWithId(url: string, id: string): boolean {
	try {
		return new URL(url).hostname.split('.')[0]?.endsWith(id) === true;
	} catch {
		return false;
	}
}

function describeFailure(label: string, error: unknown): string {
	// Only the error code: the message of a network error contains the host, i.e. a lure value.
	const err = error as { code?: unknown; cause?: { code?: unknown } } | undefined;
	const code = err?.code ?? err?.cause?.code;
	if (isConnectPhaseError(error)) {
		return `${label} call failed (${typeof code === 'string' ? code : 'error'}) before reaching the sensor; it was not counted as triggered.`;
	}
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
	// A printed block lives on the server: without --env-file, the project .env rarely has it.
	const envFileHint =
		!state.written && opts.envFile === undefined
			? ` This ${environment} block was printed, not written here: pass --env-file <copy of the server .env>.`
			: '';
	if (!existsSync(envPath)) {
		throw new CliError(`${envPath} does not exist.${envFileHint}`);
	}
	const content = readFileSync(envPath, 'utf8');

	if (state.lures.some((l) => l.fingerprints === undefined)) {
		throw new CliError(
			'This install predates decoy fingerprints, so `test` cannot tell your decoys from real values. Run `canarymark uninstall`, then `canarymark init` again.'
		);
	}

	// Only the installed variable names are ever read: nothing else in the file is touched.
	const wantedNames = state.lures.flatMap((l) => Object.values(l.variables));
	const values = readLureValues(content, wantedNames);
	const warnings: string[] = [];

	// A value is used only if it is the decoy that was installed: same fingerprint and, for a URL,
	// a first host label ending with the lure id. Anything else (a real secret that happens to sit
	// under the same name, a block never pasted) is never sent anywhere.
	const usable = state.lures.filter((lure) => {
		const bad: string[] = [];
		for (const [role, name] of Object.entries(lure.variables)) {
			const value = values.get(name);
			const expected = lure.fingerprints?.[role];
			if (
				value === undefined ||
				value === '' ||
				expected === undefined ||
				fingerprint(value) !== expected ||
				(role === 'url' && !urlEndsWithId(value, lure.id))
			) {
				bad.push(name);
			}
		}
		if (bad.length > 0) {
			warnings.push(
				`Skipped the ${lure.type} decoy: ${bad.join(', ')} in ${envPath} is missing or is not the decoy installed by CanaryMark.`
			);
		}
		return bad.length === 0;
	});
	if (usable.length === 0) {
		throw new CliError(
			`None of the installed decoys is present in ${envPath} (${wantedNames.join(', ')}). Nothing was sent. Is the decoy block there?${envFileHint}`
		);
	}
	const lureValue = (lure: (typeof usable)[number] | undefined, role: string) =>
		lure === undefined ? undefined : values.get(lure.variables[role] as string);
	const dnsLure = usable.find((l) => l.type === 'dns');
	const httpLure = usable.find((l) => l.type === 'http_key');

	// Every installed sensor is expected; only those of usable decoys are triggered and awaited.
	const expected = expectedSensors(state.lures.map((l) => l.type));
	let triggered = expectedSensors(usable.map((l) => l.type));
	if (expected.length === 0) {
		throw new CliError('This install has no lure that a test can trigger.');
	}

	const test = await deps.api.createTest(state.appId, environment);
	const dnsUrl = lureValue(dnsLure, 'url') ?? lureValue(httpLure, 'url');
	if (dnsUrl !== undefined) {
		const name = freshDnsName(dnsUrl, (deps.nonce ?? randomNonce)());
		try {
			await (deps.resolveDns ?? resolve4)(name);
		} catch (error) {
			// NXDOMAIN and friends: the query still reached the sensor.
			warnings.push(describeFailure('DNS', error));
		}
	}

	const httpUrl = lureValue(httpLure, 'url');
	const httpKey = lureValue(httpLure, 'key');
	if (httpUrl !== undefined && httpKey !== undefined) {
		const pause = deps.sleep ?? realSleep;
		for (let attempt = 0; ; attempt++) {
			try {
				await (deps.fetch ?? fetch)(httpUrl, {
					method: 'GET',
					headers: { Authorization: `Bearer ${httpKey}` },
					redirect: 'manual',
					signal: AbortSignal.timeout(HTTP_TIMEOUT_MS),
				});
				break;
			} catch (error) {
				// Only a connection that never opened is retried: any other failure may have
				// reached the sensor, and each hit is an event.
				const delay = RETRY_DELAYS_MS[attempt];
				if (isConnectPhaseError(error) && delay !== undefined) {
					await pause(delay);
					continue;
				}
				warnings.push(describeFailure('HTTP', error));
				if (isConnectPhaseError(error)) {
					// Nothing was sent: no report can ever come, so do not wait for one.
					triggered = triggered.filter((s) => s !== 'http');
				}
				break;
			}
		}
	}

	const sensors: TestReport['sensors'] = Object.fromEntries(expected.map((s) => [s, null]));
	if (!opts.wait) {
		return { sensors, ok: triggered.length === expected.length, warnings };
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
		if (triggered.every((s) => sensors[s]) || elapsed >= timeout) {
			break;
		}
		await sleep(interval);
		elapsed += interval;
	}
	return { sensors, ok: expected.every((s) => sensors[s]), warnings };
}
