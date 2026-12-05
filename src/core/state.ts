import { chmodSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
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
	lures: { id: string; type: LureKind; variables: Record<string, string> }[];
};

type StateFile = Record<string, Record<string, InstallState>>;

function read(): StateFile {
	try {
		const data = JSON.parse(readFileSync(statePath(), 'utf8'));
		return data && typeof data === 'object' && !Array.isArray(data) ? data : {};
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === 'ENOENT' || error instanceof SyntaxError) {
			return {};
		}
		throw error;
	}
}

function write(state: StateFile): void {
	mkdirSync(configDir(), { recursive: true, mode: 0o700 });
	chmodSync(configDir(), 0o700);
	// `mode` only applies when the file is created: chmod covers a pre-existing wider file.
	writeFileSync(statePath(), `${JSON.stringify(state, null, 2)}\n`, { mode: 0o600 });
	chmodSync(statePath(), 0o600);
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
