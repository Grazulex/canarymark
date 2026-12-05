import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { detectProfile } from '../profiles/index.js';
import type { Profile, Snippet } from '../profiles/types.js';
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
	now?: () => Date;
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

/** Shown instead of the token by `--print-only`. */
export const TOKEN_PLACEHOLDER = '<your current app token>';

export type SnippetsOptions = {
	environment: EnvironmentType;
	/** Issue a new token even though one exists: the API replaces it, the old one stops working. */
	replaceToken?: boolean;
	/** Print the snippets for the existing token without creating one (no API call, no write). */
	printOnly?: boolean;
};

/** The environment already has an app token: issuing a new one would kill the one in use. */
export class TokenExistsError extends CliError {
	constructor(public readonly variable: string | undefined) {
		super(
			'This environment already has an app token. A new one replaces it: the token on your server would stop working.'
		);
		this.name = 'TokenExistsError';
	}
}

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
export async function snippets(opts: SnippetsOptions, deps: SnippetsDeps): Promise<SnippetsResult> {
	const project = realpathSync(deps.cwd);
	const state = getInstall(project, opts.environment);
	if (!state) {
		throw new CliError(
			`No CanaryMark install found for ${opts.environment} in ${project}. Run \`canarymark init\` first.`
		);
	}
	const profile = detectProfile(project);
	const hasToken = state.tokenVariable !== undefined || state.tokenIssuedAt !== undefined;

	if (opts.printOnly) {
		if (state.tokenVariable === undefined) {
			throw new CliError(
				`No app token was issued for ${opts.environment} yet. Run \`canarymark snippets\` without --print-only first.`
			);
		}
		if (state.hitsUrl === undefined) {
			throw new CliError(
				`The hits URL of the current token (${state.tokenVariable}) is not recorded: it was issued by an older version. Only \`canarymark snippets\` without --print-only can print the snippets, and it replaces the token.`
			);
		}
		const variable = state.tokenVariable;
		return {
			written: false,
			variable,
			line: `${variable}=${TOKEN_PLACEHOLDER}`,
			snippets: profileSnippets(profile, variable, state.hitsUrl),
			warnings: [],
		};
	}
	if (hasToken && !opts.replaceToken) {
		throw new TokenExistsError(state.tokenVariable);
	}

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
	if (typeof created.hits_url !== 'string' || /[\r\n]/.test(created.hits_url)) {
		throw lineBreak('hits URL');
	}
	const taken = original === null ? new Set<string>() : definedNames(original);
	// A previous run already chose the name: keep it so the line is replaced, not duplicated.
	const variable = state.tokenVariable ?? pickName(created.candidates, taken);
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

	const list = profileSnippets(profile, variable, created.hits_url);
	const issued = {
		...state,
		tokenVariable: variable,
		tokenIssuedAt: (deps.now ?? (() => new Date()))().toISOString(),
		hitsUrl: created.hits_url,
	};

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
			saveInstall(project, issued);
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
	} else {
		// Name, date and URL only: the token itself is never stored.
		saveInstall(project, issued);
	}

	return {
		written: write,
		variable,
		line: `${variable}=${created.token}`,
		snippets: list,
		warnings,
	};
}

function profileSnippets(profile: Profile, variable: string, hitsUrl: string): Snippet[] {
	const configKey = variable.toLowerCase().replace(/_token$/, '') || variable.toLowerCase();
	return profile.snippets?.({ hitsUrl, configKey, envVariable: variable }) ?? [];
}
