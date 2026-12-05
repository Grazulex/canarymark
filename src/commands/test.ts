import chalk from 'chalk';
import { apiFromEnv } from '../core/api-client.js';
import { runTest } from '../core/test-runner.js';
import { CliError } from '../utils/errors.js';
import { parseEnv } from './status.js';

export type TestFlags = { env?: string; envFile?: string; wait?: boolean };

export async function test(flags: TestFlags): Promise<void> {
	const environment = parseEnv(flags.env);
	const wait = flags.wait ?? true;
	const api = apiFromEnv();

	console.error(chalk.dim('Triggering the decoys...'));
	const report = await runTest(
		{ environment, wait, envFile: flags.envFile },
		{ api, cwd: process.cwd() }
	);
	for (const warning of report.warnings) {
		console.error(chalk.yellow(warning));
	}
	if (!wait) {
		if (!report.ok) {
			throw new CliError('At least one decoy was skipped: its sensor was not triggered.');
		}
		console.log('Decoys triggered. Check the result with your alerts or `canarymark status`.');
		return;
	}
	for (const [sensor, reading] of Object.entries(report.sensors)) {
		console.log(
			reading
				? `${chalk.green('ok')}  ${sensor}: reported after ${reading.delaySeconds}s`
				: `${chalk.red('missing')}  ${sensor}: not reported in time`
		);
	}
	if (!report.ok) {
		throw new CliError('At least one sensor did not report the decoy.');
	}
}
