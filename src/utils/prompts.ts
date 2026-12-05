import * as inquirer from '@inquirer/prompts';
import { CliError } from './errors.js';

/**
 * Every prompt of the CLI goes through here. Without a terminal (a pipe, a CI job) a prompt would
 * wait forever and Node would exit with an "unsettled top-level await" warning: refuse instead.
 */
function interactive<A extends [{ message: string }, ...unknown[]], R>(
	prompt: (...args: A) => Promise<R>
): (...args: A) => Promise<R> {
	return async (...args) => {
		if (!process.stdin.isTTY) {
			throw new CliError(
				`"${args[0].message}" needs an answer, but there is no interactive terminal. Run the command in a terminal, or pass the answer as an option.`
			);
		}
		return prompt(...args);
	};
}

export const confirm = interactive(inquirer.confirm);
export const input = interactive(inquirer.input);
export const select = interactive(inquirer.select) as typeof inquirer.select;
export const checkbox = interactive(inquirer.checkbox) as typeof inquirer.checkbox;
export const password = interactive(inquirer.password);
