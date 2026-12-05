import { chmodSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { configDir, credentialsPath } from './paths.js';

export function readToken(): string | null {
	try {
		const token = readFileSync(credentialsPath(), 'utf8').trim();
		return token === '' ? null : token;
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
			return null;
		}
		throw error;
	}
}

export function writeToken(token: string): void {
	mkdirSync(configDir(), { recursive: true, mode: 0o700 });
	chmodSync(configDir(), 0o700);
	// `mode` only applies when the file is created: chmod covers a pre-existing wider file.
	writeFileSync(credentialsPath(), `${token.trim()}\n`, { mode: 0o600 });
	chmodSync(credentialsPath(), 0o600);
}

export function deleteToken(): void {
	rmSync(credentialsPath(), { force: true });
}
