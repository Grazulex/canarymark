import chalk from 'chalk';
import { writeToken } from '../core/credentials.js';
import { CliError } from '../utils/errors.js';
import { password } from '../utils/prompts.js';

export async function login(options: { token?: string }): Promise<void> {
	const token = (options.token ?? (await password({ message: 'API token', mask: '*' }))).trim();
	if (token === '') {
		throw new CliError('The token is empty.');
	}
	writeToken(token);
	console.log(chalk.green('Logged in.'));
}
