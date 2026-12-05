import chalk from 'chalk';
import { type EnvironmentType, apiFromEnv } from '../core/api-client.js';
import { ENVIRONMENTS } from '../core/install.js';
import { buildStatus } from '../core/status.js';
import { CliError } from '../utils/errors.js';

export type EnvFlag = { env?: string };

export function parseEnv(raw: string | undefined): EnvironmentType {
	const value = raw ?? 'local';
	if (!(ENVIRONMENTS as readonly string[]).includes(value)) {
		throw new CliError(`Unknown environment "${value}". Available: ${ENVIRONMENTS.join(', ')}.`);
	}
	return value as EnvironmentType;
}

export async function status(flags: EnvFlag): Promise<void> {
	const environment = parseEnv(flags.env);
	const report = await buildStatus({ environment }, { api: apiFromEnv(), cwd: process.cwd() });

	console.log(`Environment: ${environment}`);
	console.log(`Presence: ${report.presence}`);
	console.log(`Verified at: ${report.verifiedAt ?? 'never'}`);
	console.log(`Last event: ${report.lastEventAt ?? 'none'}`);
	for (const lure of report.lures) {
		const names = lure.variables.length > 0 ? ` (${lure.variables.join(', ')})` : '';
		console.log(`- ${lure.type}: ${lure.state}${names}`);
	}
	if (report.block === 'missing') {
		console.error(
			chalk.red(
				'The decoy block is gone from your .env. Run `canarymark uninstall`, then init again.'
			)
		);
	} else if (report.missingVariables.length > 0) {
		console.error(
			chalk.yellow(`Missing from the block in your .env: ${report.missingVariables.join(', ')}.`)
		);
	} else if (report.block === 'not_local') {
		console.error(chalk.dim('The block was printed, not written: it cannot be checked from here.'));
	}
}
