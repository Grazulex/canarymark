import { confirm } from '@inquirer/prompts';
import chalk from 'chalk';
import { apiFromEnv } from '../core/api-client.js';
import { uninstall as run } from '../core/uninstall.js';
import { CliError } from '../utils/errors.js';
import { type EnvFlag, parseEnv } from './status.js';

export async function uninstall(flags: EnvFlag): Promise<void> {
	const environment = parseEnv(flags.env);
	const api = apiFromEnv();
	const ok = await confirm({
		message: `Remove the decoys of "${environment}" and revoke them?`,
		default: false,
	});
	if (!ok) {
		throw new CliError('Cancelled.');
	}
	const result = await run({ environment }, { api, cwd: process.cwd() });
	if (result.status === 'removed') {
		console.error(chalk.green('Decoys removed from .env and revoked.'));
	} else {
		console.error(chalk.green('Decoys revoked.'));
		console.error(
			chalk.yellow(
				`The block was only printed, never written here: remove it by hand from the .env of your ${environment} environment.`
			)
		);
	}
}
