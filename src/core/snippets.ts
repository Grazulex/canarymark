import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { detectProfile } from '../profiles/index.js';
import type { Snippet } from '../profiles/types.js';
import { CliError } from '../utils/errors.js';
import type { ApiClient, EnvironmentType } from './api-client.js';
import {
	appendEmptyKeys,
	definedNames,
	findBlock,
	pickName,
	setInBlock,
	writeAtomic,
} from './env-file.js';
import { getInstall, saveInstall } from './state.js';

export type SnippetsDeps = {
	api: Pick<ApiClient, 'createAppToken'>;
	cwd: string;
	apiUrl: string;
};

export type SnippetsResult = {
	/** True when the token variable was written into the local .env block. */
	written: boolean;
	variable: string;
	/** The `NAME=token` line, always returned so the caller can print it when not written. */
	line: string;
	snippets: Snippet[];
	warnings: string[];
};

const VARIABLE_NAME = /^[A-Z][A-Z0-9_]*$/;

function lineBreak(label: string): CliError {
	return new CliError(
		`The CanaryMark API returned a ${label} with a line break. Nothing was written.`
	);
}

function restore(path: string, content: string | null): void {
	if (content !== null) {
		try {
			writeAtomic(path, content);
		} catch {
			// best effort: the caller reports the original error
		}
	}
}

/**
 * Generates the app token. In `local` with a written install the token variable goes inside the
 * existing block (so `uninstall` still removes it); everywhere else it is only returned.
 * The token value is never stored in state.json.
 */
export async function snippets(
	opts: { environment: EnvironmentType },
	deps: SnippetsDeps
): Promise<SnippetsResult> {
	const project = realpathSync(deps.cwd);
	const state = getInstall(project, opts.environment);
	if (!state) {
		throw new CliError(
			`No CanaryMark install found for ${opts.environment} in ${project}. Run \`canarymark init\` first.`
		);
	}
	const profile = detectProfile(project);
	const write = opts.environment === 'local' && state.written;
	const envPath = join(project, profile.targets.env);
	const examplePath = join(project, profile.targets.example);

	let original: string | null = null;
	if (write) {
		if (!existsSync(envPath)) {
			throw new CliError(`No ${profile.targets.env} in ${project}. Nothing was changed.`);
		}
		original = readFileSync(envPath, 'utf8');
		if (findBlock(original, state.header, state.footer) === null) {
			throw new CliError(
				`The block "${state.header}" cannot be located in ${profile.targets.env} (missing, duplicated or without its footer). Nothing was changed and no token was generated.`
			);
		}
	}

	const created = await deps.api.createAppToken(state.appId, opts.environment);
	if (/[\r\n]/.test(created.token)) {
		throw lineBreak('token');
	}
	const taken = original === null ? new Set<string>() : definedNames(original);
	// A previous run already chose the name: keep it so the line is replaced, not duplicated.
	const variable =
		state.tokenVariable && write ? state.tokenVariable : pickName(created.candidates, taken);
	if (variable === null) {
		throw new CliError(
			`Every name proposed for the token variable is already used in your ${profile.targets.env}. Nothing was written.`
		);
	}
	if (/[\r\n]/.test(variable) || !VARIABLE_NAME.test(variable)) {
		throw new CliError(
			`The CanaryMark API returned an invalid variable name "${variable}". Nothing was written.`
		);
	}

	const configKey = variable.toLowerCase().replace(/_token$/, '') || variable.toLowerCase();
	const list = profile.snippets?.({
		apiUrl: deps.apiUrl,
		appId: state.appId,
		configKey,
		envVariable: variable,
	});

	const warnings: string[] = [];
	if (write && original !== null) {
		const updated = setInBlock(original, state.header, state.footer, variable, created.token);
		if (updated === null) {
			throw new CliError(
				`The block "${state.header}" cannot be located in ${profile.targets.env} (missing, duplicated or without its footer).`
			);
		}
		const exampleOriginal = existsSync(examplePath) ? readFileSync(examplePath, 'utf8') : null;
		writeAtomic(envPath, updated);
		try {
			if (exampleOriginal !== null && !definedNames(exampleOriginal).has(variable)) {
				writeAtomic(examplePath, appendEmptyKeys(exampleOriginal, [variable]));
			}
			saveInstall(project, { ...state, tokenVariable: variable });
		} catch (error) {
			restore(examplePath, exampleOriginal);
			restore(envPath, original);
			throw error;
		}
		if (profile.configCachePath && existsSync(join(project, profile.configCachePath))) {
			warnings.push(
				`The configuration is cached (${profile.configCachePath}). Run \`php artisan config:cache\` again so the app sees the token.`
			);
		}
	}

	return {
		written: write,
		variable,
		line: `${variable}=${created.token}`,
		snippets: list ?? [],
		warnings,
	};
}
