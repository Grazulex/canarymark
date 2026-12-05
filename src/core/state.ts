import { chmodSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { CliError } from '../utils/errors.js';
import { configDir, statePath } from './paths.js';

export type LureKind = 'dns' | 'http_key' | 'route';

/** Names and ids only: a lure value is never stored here. */
export type InstallState = {
	appId: number;
	appName: string;
	environment: string;
	/** True when the block lives in the local .env, false when it was only printed. */
	written: boolean;
	header: string;
	footer: string;
	/** Name (never the value) of the app-token variable added by `snippets`, if any. */
	tokenVariable?: string;
	lures: { id: string; type: LureKind; variables: Record<string, string> }[];
};

type StateFile = Record<string, Record<string, InstallState>>;

const isObject = (v: unknown): v is Record<string, unknown> =>
	typeof v === 'object' && v !== null && !Array.isArray(v);

function corrupt(): CliError {
	return new CliError(`${statePath()} is corrupt. Fix or delete it, then run the command again.`);
}

function read(): StateFile {
	let raw: string;
	try {
		raw = readFileSync(statePath(), 'utf8');
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
			return {};
		}
		throw error;
	}
	let data: unknown;
	try {
		data = JSON.parse(raw);
	} catch {
		throw corrupt();
	}
	if (!isObject(data)) {
		throw corrupt();
	}
	for (const environments of Object.values(data)) {
		if (!isObject(environments) || !Object.values(environments).every(isObject)) {
			throw corrupt();
		}
	}
	return data as StateFile;
}

function write(state: StateFile): void {
	mkdirSync(configDir(), { recursive: true, mode: 0o700 });
	chmodSync(configDir(), 0o700);
	const temp = `${statePath()}.${process.pid}.${Date.now()}.tmp`;
	try {
		writeFileSync(temp, `${JSON.stringify(state, null, 2)}\n`, { mode: 0o600 });
		chmodSync(temp, 0o600);
		renameSync(temp, statePath());
	} catch (error) {
		rmSync(temp, { force: true });
		throw error;
	}
}

export function getInstall(projectPath: string, environment: string): InstallState | null {
	return read()[projectPath]?.[environment] ?? null;
}

export function saveInstall(projectPath: string, install: InstallState): void {
	const state = read();
	state[projectPath] = { ...state[projectPath], [install.environment]: install };
	write(state);
}

export function deleteInstall(projectPath: string, environment: string): void {
	const state = read();
	if (!state[projectPath]?.[environment]) {
		return;
	}
	delete state[projectPath][environment];
	if (Object.keys(state[projectPath]).length === 0) {
		delete state[projectPath];
	}
	write(state);
}
