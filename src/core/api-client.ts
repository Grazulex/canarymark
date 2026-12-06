import { CliError } from '../utils/errors.js';
import { readToken } from './credentials.js';

export type EnvironmentType = 'local' | 'ci' | 'staging' | 'production';
export type LureType = 'dns' | 'http_key';
export type Profile = 'laravel' | 'dotenv';
export type Presence = 'declared' | 'verified' | 'absent';

export interface App {
	id: number;
	name: string;
}

export interface LureVariable {
	role: string;
	candidates: string[];
	value: string;
}

export interface GeneratedLure {
	id: string;
	type: LureType;
	variables: LureVariable[];
}

export interface LureBatch {
	batch_id: string;
	block: { header: string; footer: string };
	lures: GeneratedLure[];
}

/** lure public id => role => variable name */
export type VariableNames = Record<string, Record<string, string>>;

export interface Status {
	presence: Presence;
	verified_at: string | null;
	last_event_at: string | null;
	lures: { id: string; type: LureType; state: string; variables: Record<string, string> }[];
}

export interface AppToken {
	token: string;
	candidates: string[];
	hits_url: string;
	routes: string[];
}

export interface SensorTest {
	id: number;
	expires_at: string;
}

export interface SensorReading {
	received_at: string;
	delay_seconds: number;
}

export interface SensorTestResult {
	sensors: { dns?: SensorReading | null; http?: SensorReading | null };
}

export const RETRY_DELAYS_MS = [500, 1000];

/**
 * Errors raised while the TCP connection is being opened: no request byte can
 * have left, so retrying is safe even for a POST. ECONNRESET is left out on
 * purpose: it can also hit after the request was sent.
 */
const CONNECT_PHASE_CODES = new Set([
	'UND_ERR_CONNECT_TIMEOUT',
	'ECONNREFUSED',
	'EAI_AGAIN',
	'ENETUNREACH',
	'EHOSTUNREACH',
]);

const defaultSleep = (ms: number): Promise<void> =>
	new Promise((resolve) => setTimeout(resolve, ms));

export function isConnectPhaseError(error: unknown): boolean {
	const code = (error as { cause?: { code?: unknown } } | null)?.cause?.code;
	return typeof code === 'string' && CONNECT_PHASE_CODES.has(code);
}

/** `aws` lures are v1: whatever the API returns about them is ignored. */
const isSupported = (type: string): boolean => type !== 'aws';

export class ApiClient {
	private readonly baseUrl: string;

	constructor(
		baseUrl: string,
		private readonly token: string,
		private readonly fetchImpl: typeof fetch = fetch,
		private readonly sleep: (ms: number) => Promise<void> = defaultSleep
	) {
		this.baseUrl = baseUrl.replace(/\/+$/, '');
	}

	ensureApp(name: string): Promise<App> {
		return this.request<App>('POST', '/v1/apps', { name });
	}

	async createLures(
		appId: number,
		body: { environment: EnvironmentType; profile: Profile; types: LureType[] }
	): Promise<LureBatch> {
		const batch = await this.request<LureBatch>('POST', `/v1/apps/${appId}/lures`, body);
		return { ...batch, lures: batch.lures.filter((lure) => isSupported(lure.type)) };
	}

	confirmLures(
		appId: number,
		batchId: string,
		variables: VariableNames
	): Promise<{ presence: Presence }> {
		return this.request('POST', `/v1/apps/${appId}/lures/${batchId}/confirm`, { variables });
	}

	async status(appId: number, environment: EnvironmentType): Promise<Status> {
		const status = await this.request<Status>(
			'GET',
			`/v1/apps/${appId}/status?environment=${encodeURIComponent(environment)}`
		);
		return { ...status, lures: status.lures.filter((lure) => isSupported(lure.type)) };
	}

	createAppToken(appId: number, environment: EnvironmentType): Promise<AppToken> {
		return this.request('POST', `/v1/apps/${appId}/app-token`, { environment });
	}

	async revokeLures(appId: number, environment: EnvironmentType): Promise<void> {
		await this.request('DELETE', `/v1/apps/${appId}/environments/${environment}/lures`);
	}

	createTest(appId: number, environment: EnvironmentType): Promise<SensorTest> {
		return this.request('POST', `/v1/apps/${appId}/tests`, { environment });
	}

	async getTest(id: number): Promise<SensorTestResult> {
		const result = await this.request<SensorTestResult & { sensors: Record<string, unknown> }>(
			'GET',
			`/v1/tests/${id}`
		);
		const { aws: _aws, ...sensors } = result.sensors;
		return { sensors };
	}

	private async request<T>(method: string, path: string, body?: unknown): Promise<T> {
		const headers: Record<string, string> = {
			Accept: 'application/json',
			Authorization: `Bearer ${this.token}`,
		};
		if (body !== undefined) {
			headers['Content-Type'] = 'application/json';
		}

		let response: Response | undefined;
		for (let attempt = 0; response === undefined; attempt++) {
			try {
				response = await this.fetchImpl(`${this.baseUrl}${path}`, {
					method,
					headers,
					body: body === undefined ? undefined : JSON.stringify(body),
				});
			} catch (error) {
				const delay = RETRY_DELAYS_MS[attempt];
				if (delay === undefined || !isConnectPhaseError(error)) {
					throw new CliError(
						`Could not reach the CanaryMark API at ${this.baseUrl}. Check your connection.`
					);
				}
				await this.sleep(delay);
			}
		}

		if (!response.ok) {
			throw new CliError(await errorMessage(response));
		}
		if (response.status === 204) {
			return undefined as T;
		}
		return (await response.json()) as T;
	}
}

async function errorMessage(response: Response): Promise<string> {
	try {
		const body = (await response.json()) as { error?: { message?: unknown } };
		if (typeof body.error?.message === 'string') {
			return body.error.message;
		}
	} catch {
		// not JSON: fall through to the generic message
	}
	return `The CanaryMark API answered with an unexpected error (HTTP ${response.status}).`;
}

/** The hosted CanaryMark API. CANARYMARK_API_URL overrides it (a local or test server). */
export const DEFAULT_API_URL = 'https://canarymark.dev';

export function apiUrlFromEnv(): string {
	const url = process.env.CANARYMARK_API_URL?.trim();
	return url ? url : DEFAULT_API_URL;
}

export function apiFromEnv(): ApiClient {
	const url = apiUrlFromEnv();
	const token = readToken();
	if (!token) {
		throw new CliError('You are not logged in. Run `canarymark login` first.');
	}
	return new ApiClient(url, token);
}
