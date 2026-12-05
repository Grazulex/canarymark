import chalk from 'chalk';
import { deleteToken } from '../core/credentials.js';

export function logout(): void {
	deleteToken();
	console.log(chalk.green('Logged out.'));
}
