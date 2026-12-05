import { homedir } from 'node:os';
import { join } from 'node:path';

/** ~/.config/canarymark, or $XDG_CONFIG_HOME/canarymark. Read lazily so tests can override it. */
export function configDir(): string {
	const xdg = process.env.XDG_CONFIG_HOME;
	const base = xdg && xdg !== '' ? xdg : join(homedir(), '.config');
	return join(base, 'canarymark');
}

export function credentialsPath(): string {
	return join(configDir(), 'credentials');
}

export function statePath(): string {
	return join(configDir(), 'state.json');
}
