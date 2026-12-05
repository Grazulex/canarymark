import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { detectProfile } from '../profiles/index.js';
import { CliError } from '../utils/errors.js';
import type { ApiClient, EnvironmentType } from './api-client.js';
import { findBlock, removeBlock, removeKeys, writeAtomic } from './env-file.js';
import { deleteInstall, getInstall } from './state.js';

export type UninstallDeps = {
	api: Pick<ApiClient, 'revokeLures'>;
	cwd: string;
};

export type UninstallResult = { status: 'removed' | 'revoked_only' };

function restore(path: string, content: string | null): boolean {
	if (content === null) {
		return true;
	}
	try {
		writeAtomic(path, content);
		return true;
	} catch {
		return false;
	}
}

/**
 * Removes the block (and the example keys) from the local files when the install wrote them, then
 * revokes the lures. An install that was only printed is revoked without touching any file.
 * No prompt and no console output here.
 */
export async function uninstall(
	opts: { environment: EnvironmentType },
	deps: UninstallDeps
): Promise<UninstallResult> {
	const project = realpathSync(deps.cwd);
	// Read first: a corrupt state.json must fail before any file or API call.
	const state = getInstall(project, opts.environment);
	if (!state) {
		throw new CliError(
			`No CanaryMark install found for ${opts.environment} in ${project}. Nothing to remove.`
		);
	}

	if (!state.written) {
		await deps.api.revokeLures(state.appId, opts.environment);
		deleteInstall(project, opts.environment);
		return { status: 'revoked_only' };
	}

	const profile = detectProfile(project);
	const envPath = join(project, profile.targets.env);
	const examplePath = join(project, profile.targets.example);
	const missing = new CliError(
		`The block "${state.header}" cannot be located in ${profile.targets.env} (missing, duplicated or without its footer). Nothing was changed and the lures were not revoked. Put the block back, or remove the install by hand.`
	);
	if (!existsSync(envPath)) {
		throw missing;
	}
	const original = readFileSync(envPath, 'utf8');
	if (findBlock(original, state.header, state.footer) === null) {
		throw missing;
	}

	const cleaned = removeBlock(original, state.header, state.footer) as string;
	const names = [
		...state.lures.flatMap((lure) => Object.values(lure.variables)),
		...(state.tokenVariable ? [state.tokenVariable] : []),
	];
	const exampleOriginal = existsSync(examplePath) ? readFileSync(examplePath, 'utf8') : null;

	writeAtomic(envPath, cleaned);
	try {
		if (exampleOriginal !== null) {
			writeAtomic(examplePath, removeKeys(exampleOriginal, names));
		}
		await deps.api.revokeLures(state.appId, opts.environment);
	} catch (error) {
		const exampleRestored = restore(examplePath, exampleOriginal);
		const envRestored = restore(envPath, original);
		if (!envRestored || !exampleRestored) {
			const reason = error instanceof Error ? error.message : String(error);
			throw new CliError(
				`${reason}\nThe files could not be restored: check ${profile.targets.env} and ${profile.targets.example} by hand, then run \`canarymark uninstall\` again.`
			);
		}
		throw error;
	}
	deleteInstall(project, opts.environment);
	return { status: 'removed' };
}
