import chalk from 'chalk';
import { apiFromEnv } from '../core/api-client.js';
import {
	BlockNotFoundError,
	NoInstallError,
	findRemoteInstall,
	revokeRemote,
	uninstall as run,
} from '../core/uninstall.js';
import { CliError } from '../utils/errors.js';
import { confirm } from '../utils/prompts.js';
import { parseEnv } from './status.js';

export type UninstallFlags = { env?: string; app?: string };

async function confirmOrCancel(message: string): Promise<void> {
	if (!(await confirm({ message, default: false }))) {
		throw new CliError('Cancelled. Nothing was changed.');
	}
}

export async function uninstall(flags: UninstallFlags): Promise<void> {
	const environment = parseEnv(flags.env);
	const api = apiFromEnv();
	const cwd = process.cwd();
	await confirmOrCancel(`Remove the decoys of "${environment}" and revoke them?`);

	let result: Awaited<ReturnType<typeof run>>;
	try {
		result = await run({ environment, app: flags.app }, { api, cwd });
	} catch (error) {
		if (error instanceof BlockNotFoundError) {
			console.error(chalk.yellow(error.message));
			await confirmOrCancel(
				'Decoy block not found in .env: revoke the decoys anyway and forget this install? The file will not be touched.'
			);
			result = await run({ environment, app: flags.app, force: true }, { api, cwd });
		} else if (error instanceof NoInstallError && flags.app !== undefined) {
			// No local state (lost, corrupt and deleted, or the project moved): revoke by app name.
			const found = await findRemoteInstall({ app: flags.app, environment }, { api });
			await confirmOrCancel(
				`No local install here, but the app "${flags.app.trim()}" has decoys in ${environment} (${found.lures} active). Revoke them all? No file will be touched.`
			);
			await revokeRemote({ appId: found.appId, environment }, { api });
			console.error(chalk.green('Decoys revoked.'));
			console.error(
				chalk.yellow(
					`Remove the decoy block by hand from the .env where it was pasted (${environment}).`
				)
			);
			return;
		} else {
			throw error;
		}
	}

	if (result.status === 'removed') {
		console.error(chalk.green('Decoys removed from .env and revoked.'));
	} else if (result.status === 'revoked_forgotten') {
		console.error(chalk.green('Decoys revoked and install forgotten. Your .env was not touched.'));
	} else {
		console.error(chalk.green('Decoys revoked.'));
		console.error(
			chalk.yellow(
				`The block was only printed, never written here: remove it by hand from the .env of your ${environment} environment.`
			)
		);
	}
}
