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

export type UninstallOptions = {
	environment: EnvironmentType;
	/** Must match the installed app when given. */
	app?: string;
	/**
	 * Set by the command only after the user confirmed: when the written block cannot be located,
	 * revoke anyway and forget the install, without touching .env.
	 */
	force?: boolean;
};

/** `revoked_forgotten`: the block was lost, the lures were revoked and .env was left alone. */
export type UninstallResult = { status: 'removed' | 'revoked_only' | 'revoked_forgotten' };

/** No state for this project and environment. */
export class NoInstallError extends CliError {
	constructor(environment: string, project: string) {
		super(
			`No CanaryMark install found for ${environment} in ${project}. If the decoys were installed from another folder or the local state was lost, run \`canarymark uninstall --env ${environment} --app <name>\` to revoke them by app name.`
		);
		this.name = 'NoInstallError';
	}
}

/** The written block cannot be located: only a confirmed `force` goes on. */
export class BlockNotFoundError extends CliError {
	constructor(header: string, file: string) {
		super(
			`The block "${header}" cannot be located in ${file} (missing, duplicated or without its footer). Nothing was changed and the lures were not revoked.`
		);
		this.name = 'BlockNotFoundError';
	}
}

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
	opts: UninstallOptions,
	deps: UninstallDeps
): Promise<UninstallResult> {
	const project = realpathSync(deps.cwd);
	// Read first: a corrupt state.json must fail before any file or API call.
	const state = getInstall(project, opts.environment);
	if (!state) {
		throw new NoInstallError(opts.environment, project);
	}
	if (opts.app !== undefined && opts.app.trim() !== state.appName) {
		throw new CliError(
			`The ${opts.environment} install in ${project} belongs to the app "${state.appName}", not "${opts.app.trim()}". Nothing was changed.`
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
	const names = [
		...state.lures.flatMap((lure) => Object.values(lure.variables)),
		...(state.tokenVariable ? [state.tokenVariable] : []),
	];
	const original = existsSync(envPath) ? readFileSync(envPath, 'utf8') : null;
	if (original === null || findBlock(original, state.header, state.footer) === null) {
		if (!opts.force) {
			throw new BlockNotFoundError(state.header, profile.targets.env);
		}
		// Confirmed by the user: revoke, drop the empty example keys we added, forget the install.
		// .env is never touched. The API revoke is idempotent, so a retry after a failure is safe.
		await deps.api.revokeLures(state.appId, opts.environment);
		if (existsSync(examplePath)) {
			const example = readFileSync(examplePath, 'utf8');
			const cleanedExample = removeKeys(example, names);
			if (cleanedExample !== example) {
				writeAtomic(examplePath, cleanedExample);
			}
		}
		deleteInstall(project, opts.environment);
		return { status: 'revoked_forgotten' };
	}

	const cleaned = removeBlock(original, state.header, state.footer) as string;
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

/**
 * The way out when the local state is gone (deleted, corrupt, project moved): finds the app by
 * name and counts its active decoys in the environment. Sends only the app name and environment.
 * Note: the API's "find or create" route creates an empty app when the name is unknown.
 */
export async function findRemoteInstall(
	opts: { app: string; environment: EnvironmentType },
	deps: { api: Pick<ApiClient, 'ensureApp' | 'status'> }
): Promise<{ appId: number; lures: number }> {
	const app = opts.app.trim();
	if (app === '') {
		throw new CliError('The app name is empty.');
	}
	const found = await deps.api.ensureApp(app);
	const remote = await deps.api.status(found.id, opts.environment);
	// A declared or verified environment may list no lure (a partial revoke keeps its batch
	// confirmed, and init then gets 409): only a fully absent one has nothing to revoke.
	if (remote.presence === 'absent' && remote.lures.length === 0) {
		throw new CliError(
			`No active decoys for the app "${app}" in ${opts.environment} on CanaryMark. Nothing to revoke.`
		);
	}
	return { appId: found.id, lures: remote.lures.length };
}

/** Revokes every decoy of the environment on the API. Touches no file and no local state. */
export async function revokeRemote(
	opts: { appId: number; environment: EnvironmentType },
	deps: { api: Pick<ApiClient, 'revokeLures'> }
): Promise<void> {
	await deps.api.revokeLures(opts.appId, opts.environment);
}
